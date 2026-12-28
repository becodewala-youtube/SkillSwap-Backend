import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Server } from 'socket.io';
import Message from '../models/Message.js';
import Notification from '../models/Notification.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Block from '../models/Block.js';
import CallLog from '../models/CallLog.js';
import { authenticateSocket } from '../middleware/auth.js';
import { createSocketRateLimiter } from '../middleware/rateLimiters.js';
import { ACTIVE_EXCHANGE_STATUSES, MESSAGE_TYPES } from '../constants/index.js';
import { logger } from '../utils/logger.js';
import { setIO } from './io.js';

const RING_TIMEOUT_MS = 60_000;
const CALL_SWEEP_INTERVAL_MS = 30_000;

export const authorizeExchangeParticipant = async (
  requestId,
  userId,
  allowedStatuses = ACTIVE_EXCHANGE_STATUSES
) => {
  if (!requestId || !mongoose.Types.ObjectId.isValid(requestId)) {
    return { ok: false, reason: 'Invalid request ID' };
  }

  const request = await SkillExchangeRequest.findById(requestId);
  if (!request) {
    return { ok: false, reason: 'Exchange request not found' };
  }

  const senderId = request.senderId.toString();
  const receiverId = request.receiverId.toString();
  if (senderId !== userId && receiverId !== userId) {
    return { ok: false, reason: 'Not authorized for this exchange' };
  }

  if (allowedStatuses && !allowedStatuses.includes(request.status)) {
    return { ok: false, reason: 'Exchange is not active' };
  }

  const otherUserId = senderId === userId ? receiverId : senderId;
  return { ok: true, request, otherUserId };
};

const finalizeCallLog = async (callId, call, finalStatus) => {
  try {
    const endedAt = new Date();
    const durationSeconds = call.connectedAt
      ? Math.max(0, Math.round((endedAt.getTime() - call.connectedAt) / 1000))
      : 0;
    await CallLog.updateOne(
      { callId },
      { $set: { status: finalStatus, endedAt, durationSeconds } }
    );
  } catch (err) {
    logger.warn({ err, callId }, 'Failed to finalize CallLog');
  }
};

export const initSocket = (httpServer, allowedOrigins) => {
  const io = new Server(httpServer, {
    cors: {
      origin: allowedOrigins,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    maxHttpBufferSize: 1e6,
  });

  // Track multi-tab sockets per user: Map<userId, Set<socketId>>
  const userSockets = new Map();
  // Track active calls with server-generated UUIDs and timestamps
  const activeCalls = new Map();
  const socketLimiter = createSocketRateLimiter({ maxEvents: 40, windowMs: 10_000 });

  const emitToUser = (userId, event, payload) => {
    io.to(`user_${userId}`).emit(event, payload);
  };

  const hasOnlineSockets = (userId) => {
    const sockets = userSockets.get(userId);
    return Boolean(sockets && sockets.size > 0);
  };

  const sweepInterval = setInterval(() => {
    const now = Date.now();
    for (const [callId, call] of activeCalls.entries()) {
      if (call.status === 'ringing' && now - call.createdAt > RING_TIMEOUT_MS) {
        activeCalls.delete(callId);
        void finalizeCallLog(callId, call, 'missed');
        emitToUser(call.caller, 'call_ended', { callId, reason: 'timeout' });
        emitToUser(call.callee, 'call_ended', { callId, reason: 'timeout' });
      }
    }
  }, CALL_SWEEP_INTERVAL_MS);
  sweepInterval.unref?.();

  io.use(authenticateSocket);

  io.on('connection', (socket) => {
    const userId = socket.userId;

    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    userSockets.get(userId).add(socket.id);
    socket.join(`user_${userId}`);

    socket.on('join_chat', async (requestId) => {
      if (!socketLimiter.allow(socket.id)) {
        socket.emit('error', { message: 'Rate limit exceeded' });
        return;
      }
      try {
        const auth = await authorizeExchangeParticipant(requestId, userId);
        if (!auth.ok) {
          socket.emit('error', { message: auth.reason });
          return;
        }
        socket.join(`chat_${requestId}`);
      } catch {
        socket.emit('error', { message: 'Failed to join chat' });
      }
    });

    socket.on('leave_chat', (requestId) => {
      if (typeof requestId === 'string' && mongoose.Types.ObjectId.isValid(requestId)) {
        socket.leave(`chat_${requestId}`);
      }
    });

    socket.on('send_message', async (data) => {
      try {
        if (!socketLimiter.allow(socket.id)) {
          socket.emit('error', { message: 'Rate limit exceeded' });
          return;
        }
        if (!data || typeof data !== 'object') {
          socket.emit('error', { message: 'Invalid message payload' });
          return;
        }

        const { requestId, content, messageType = 'text', attachment } = data;
        if (typeof content !== 'string' || !content.trim() || content.length > 1000) {
          socket.emit('error', { message: 'Message content must be 1-1000 characters' });
          return;
        }

        if (!MESSAGE_TYPES.includes(messageType)) {
          socket.emit('error', { message: 'Invalid message type' });
          return;
        }

        const auth = await authorizeExchangeParticipant(requestId, userId);
        if (!auth.ok) {
          socket.emit('error', { message: auth.reason });
          return;
        }

        const receiverId = auth.otherUserId;
        if (await Block.isBlockedEitherWay(userId, receiverId)) {
          socket.emit('error', { message: 'Messaging is unavailable with this user' });
          return;
        }

        const sanitizedAttachment =
          attachment && typeof attachment === 'object'
            ? {
                url: typeof attachment.url === 'string' ? attachment.url : undefined,
                name: typeof attachment.name === 'string' ? attachment.name.slice(0, 255) : undefined,
                size: typeof attachment.size === 'number' ? attachment.size : undefined,
                type: typeof attachment.type === 'string' ? attachment.type : undefined,
              }
            : null;

        const receiverOnline = hasOnlineSockets(receiverId);
        const now = new Date();
        const newMessage = new Message({
          senderId: userId,
          receiverId,
          requestId,
          content: content.trim(),
          messageType,
          attachment: sanitizedAttachment,
          isDelivered: receiverOnline,
          deliveredAt: receiverOnline ? now : undefined,
          timestamp: now,
        });

        await newMessage.save();
        await newMessage.populate('senderId', 'name avatar');

        io.to(`chat_${requestId}`).emit('new_message', newMessage);

        const notification = await Notification.create({
          userId: receiverId,
          type: 'message',
          title: 'New Message',
          message: `New message from ${socket.user.name}`,
          data: { requestId: auth.request._id, userId: socket.user._id, messageId: newMessage._id },
        });

        emitToUser(receiverId, 'notification', {
          type: 'message',
          notification,
          message: `New message from ${socket.user.name}`,
          data: { requestId, senderId: userId, messageId: newMessage._id },
        });
      } catch (err) {
        logger.error({ err, userId }, 'Socket send_message error');
        socket.emit('error', { message: 'Failed to send message' });
      }
    });

    socket.on('typing', async (data) => {
      try {
        if (!data || typeof data !== 'object') return;
        const { requestId } = data;
        const auth = await authorizeExchangeParticipant(requestId, userId);
        if (!auth.ok) return;

        socket.to(`chat_${requestId}`).emit('user_typing', {
          userId,
          name: socket.user.name,
        });
      } catch {
        // Ignore transient typing errors
      }
    });

    socket.on('stop_typing', async (data) => {
      try {
        if (!data || typeof data !== 'object') return;
        const { requestId } = data;
        const auth = await authorizeExchangeParticipant(requestId, userId);
        if (!auth.ok) return;

        socket.to(`chat_${requestId}`).emit('user_stop_typing', { userId });
      } catch {
        // Ignore transient typing errors
      }
    });

    socket.on('call_user', async (data) => {
      try {
        if (!socketLimiter.allow(socket.id)) {
          socket.emit('call_failed', { message: 'Rate limit exceeded' });
          return;
        }
        if (!data || typeof data !== 'object') {
          socket.emit('call_failed', { message: 'Invalid call payload' });
          return;
        }

        const { requestId, callType = 'video', targetUserId } = data;
        if (callType !== 'audio' && callType !== 'video') {
          socket.emit('call_failed', { message: 'Invalid call type' });
          return;
        }

        const auth = await authorizeExchangeParticipant(requestId, userId);
        if (!auth.ok) {
          socket.emit('call_failed', { message: auth.reason });
          return;
        }

        const calleeId = auth.otherUserId;
        if (targetUserId && targetUserId !== calleeId) {
          socket.emit('call_failed', { message: 'Not authorized to call this user for this exchange' });
          return;
        }

        if (await Block.isBlockedEitherWay(userId, calleeId)) {
          socket.emit('call_failed', { message: 'Calling is unavailable with this user' });
          return;
        }

        const callId = crypto.randomUUID();

        if (!hasOnlineSockets(calleeId)) {
          await CallLog.create({
            callId,
            requestId: auth.request._id,
            callerId: userId,
            calleeId,
            callType,
            status: 'missed',
            endedAt: new Date(),
          }).catch((err) => logger.warn({ err }, 'Failed to persist missed CallLog'));

          socket.emit('call_failed', { message: 'User is not online' });
          return;
        }

        activeCalls.set(callId, {
          caller: userId,
          callee: calleeId,
          callType,
          requestId,
          status: 'ringing',
          createdAt: Date.now(),
          connectedAt: null,
        });

        await CallLog.create({
          callId,
          requestId: auth.request._id,
          callerId: userId,
          calleeId,
          callType,
          status: 'ringing',
        }).catch((err) => logger.warn({ err }, 'Failed to create CallLog'));

        socket.emit('call_initiated', { callId, requestId, callType });
        emitToUser(calleeId, 'incoming_call', {
          callId,
          callerId: userId,
          callerName: socket.user.name,
          callerAvatar: socket.user.avatar,
          callType,
          requestId,
        });
      } catch (err) {
        logger.error({ err, userId }, 'Socket call_user error');
        socket.emit('call_failed', { message: 'Failed to initiate call' });
      }
    });

    socket.on('answer_call', (data) => {
      if (!data || typeof data !== 'object') return;
      const { callId, accepted } = data;
      const call = activeCalls.get(callId);
      if (!call || call.callee !== userId || call.status !== 'ringing') {
        return;
      }

      if (accepted === true) {
        call.status = 'connected';
        call.connectedAt = Date.now();
        activeCalls.set(callId, call);
        CallLog.updateOne(
          { callId },
          { $set: { status: 'connected', connectedAt: new Date(call.connectedAt) } }
        ).catch((err) => logger.warn({ err, callId }, 'Failed to update CallLog connected'));
        emitToUser(call.caller, 'call_answered', { callId, accepted: true });
      } else {
        activeCalls.delete(callId);
        void finalizeCallLog(callId, call, 'rejected');
        emitToUser(call.caller, 'call_answered', { callId, accepted: false });
      }
    });

    socket.on('end_call', (data) => {
      if (!data || typeof data !== 'object') return;
      const { callId } = data;
      const call = activeCalls.get(callId);
      if (!call) return;
      if (call.caller !== userId && call.callee !== userId) return;

      activeCalls.delete(callId);
      void finalizeCallLog(callId, call, call.status === 'connected' ? 'ended' : 'missed');
      const otherUserId = call.caller === userId ? call.callee : call.caller;
      emitToUser(otherUserId, 'call_ended', { callId });
      emitToUser(call.caller, 'call_ended', { callId });
    });

    const relayWebRTCSignal = (eventName, payloadField) => (data) => {
      if (!data || typeof data !== 'object') return;
      const { callId } = data;
      const call = activeCalls.get(callId);
      if (!call) return;
      if (call.caller !== userId && call.callee !== userId) return;

      const otherUserId = call.caller === userId ? call.callee : call.caller;
      emitToUser(otherUserId, eventName, {
        [payloadField]: data[payloadField],
        callId,
        senderId: userId,
      });
    };

    socket.on('webrtc_offer', relayWebRTCSignal('webrtc_offer', 'offer'));
    socket.on('webrtc_answer', relayWebRTCSignal('webrtc_answer', 'answer'));
    socket.on('webrtc_ice_candidate', relayWebRTCSignal('webrtc_ice_candidate', 'candidate'));

    socket.on('disconnect', () => {
      socketLimiter.clear(socket.id);
      const sockets = userSockets.get(userId);
      if (sockets) {
        sockets.delete(socket.id);
        if (sockets.size === 0) {
          userSockets.delete(userId);
          for (const [callId, call] of activeCalls.entries()) {
            if (call.caller === userId || call.callee === userId) {
              const otherUserId = call.caller === userId ? call.callee : call.caller;
              emitToUser(otherUserId, 'call_ended', { callId });
              activeCalls.delete(callId);
              void finalizeCallLog(callId, call, call.status === 'connected' ? 'ended' : 'missed');
            }
          }
        }
      }
    });
  });

  setIO(io);
  return { io, activeCalls, userSockets, sweepInterval };
};
