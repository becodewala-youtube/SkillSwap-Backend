import express from 'express';
import { body } from 'express-validator';
import Message from '../models/Message.js';
import Notification from '../models/Notification.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Block from '../models/Block.js';
import { authenticate } from '../middleware/auth.js';
import {
  handleValidation,
  validateMessage,
  validateObjectId,
  validatePagination,
} from '../middleware/validation.js';
import { ACTIVE_EXCHANGE_STATUSES } from '../constants/index.js';
import { getIO } from '../socket/io.js';
import { logger } from '../utils/logger.js';

const router = express.Router();

// Get messages for a request (read-only; use PUT /read/:requestId to mark read)
router.get('/request/:requestId', authenticate, validateObjectId('requestId'), validatePagination, async (req, res) => {
  try {
    const { requestId } = req.params;
    const page = req.query.page || 1;
    const limit = req.query.limit || 50;

    const request = await SkillExchangeRequest.findById(requestId);
    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const userIdStr = req.user._id.toString();
    if (request.senderId.toString() !== userIdStr && request.receiverId.toString() !== userIdStr) {
      return res.status(403).json({ message: 'Not authorized to view these messages' });
    }

    const skip = (page - 1) * limit;

    const [messages, total] = await Promise.all([
      Message.find({ requestId })
        .populate('senderId', 'name avatar')
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(limit),
      Message.countDocuments({ requestId }),
    ]);

    res.json({
      messages: messages.reverse(),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    logger.error({ err: error }, 'Get messages error');
    res.status(500).json({ message: 'Error fetching messages' });
  }
});

// Get user's conversations in a single aggregation pipeline (fixes N+1)
router.get('/conversations', authenticate, async (req, res) => {
  try {
    const userId = req.user._id;
    const userIdStr = userId.toString();

    const rows = await SkillExchangeRequest.aggregate([
      {
        $match: {
          $or: [{ senderId: userId }, { receiverId: userId }],
          status: { $in: ACTIVE_EXCHANGE_STATUSES },
        },
      },
      {
        $lookup: {
          from: 'messages',
          let: { reqId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$requestId', '$$reqId'] } } },
            { $sort: { timestamp: -1 } },
            { $limit: 1 },
            {
              $lookup: {
                from: 'users',
                localField: 'senderId',
                foreignField: '_id',
                pipeline: [{ $project: { name: 1, avatar: 1 } }],
                as: 'senderDoc',
              },
            },
            {
              $addFields: {
                senderId: { $ifNull: [{ $arrayElemAt: ['$senderDoc', 0] }, '$senderId'] },
              },
            },
            { $project: { senderDoc: 0 } },
          ],
          as: 'lastMessageArr',
        },
      },
      {
        $lookup: {
          from: 'messages',
          let: { reqId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$requestId', '$$reqId'] },
                    { $eq: ['$receiverId', userId] },
                    { $eq: ['$isRead', false] },
                  ],
                },
              },
            },
            { $count: 'count' },
          ],
          as: 'unreadArr',
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'senderId',
          foreignField: '_id',
          pipeline: [{ $project: { name: 1, avatar: 1 } }],
          as: 'senderUser',
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'receiverId',
          foreignField: '_id',
          pipeline: [{ $project: { name: 1, avatar: 1 } }],
          as: 'receiverUser',
        },
      },
      {
        $lookup: {
          from: 'skills',
          localField: 'senderSkillId',
          foreignField: '_id',
          pipeline: [{ $project: { title: 1 } }],
          as: 'senderSkill',
        },
      },
      {
        $lookup: {
          from: 'skills',
          localField: 'receiverSkillId',
          foreignField: '_id',
          pipeline: [{ $project: { title: 1 } }],
          as: 'receiverSkill',
        },
      },
      {
        $addFields: {
          lastMessage: { $ifNull: [{ $arrayElemAt: ['$lastMessageArr', 0] }, null] },
          unreadCount: { $ifNull: [{ $arrayElemAt: ['$unreadArr.count', 0] }, 0] },
          lastActivityAt: {
            $ifNull: [{ $arrayElemAt: ['$lastMessageArr.timestamp', 0] }, '$updatedAt'],
          },
          senderId: { $ifNull: [{ $arrayElemAt: ['$senderUser', 0] }, '$senderId'] },
          receiverId: { $ifNull: [{ $arrayElemAt: ['$receiverUser', 0] }, '$receiverId'] },
          senderSkillId: { $ifNull: [{ $arrayElemAt: ['$senderSkill', 0] }, '$senderSkillId'] },
          receiverSkillId: { $ifNull: [{ $arrayElemAt: ['$receiverSkill', 0] }, '$receiverSkillId'] },
        },
      },
      {
        $project: {
          lastMessageArr: 0,
          unreadArr: 0,
          senderUser: 0,
          receiverUser: 0,
          senderSkill: 0,
          receiverSkill: 0,
        },
      },
      { $sort: { lastActivityAt: -1 } },
    ]);

    const conversations = rows.map((row) => {
      const { lastMessage, unreadCount, lastActivityAt: _lastActivityAt, ...request } = row;
      const otherUser =
        String(request.senderId?._id || request.senderId) === userIdStr
          ? request.receiverId
          : request.senderId;

      return { request, lastMessage, unreadCount, otherUser };
    });

    res.json({ conversations });
  } catch (error) {
    logger.error({ err: error }, 'Get conversations error');
    res.status(500).json({ message: 'Error fetching conversations' });
  }
});

// Send message (unified with Socket.IO delivery + persisted Notification + block check)
router.post('/', authenticate, validateMessage, async (req, res) => {
  try {
    const { requestId, content, messageType = 'text', attachment } = req.body;

    const request = await SkillExchangeRequest.findById(requestId);
    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const userIdStr = req.user._id.toString();
    const isSender = request.senderId.toString() === userIdStr;
    const isReceiver = request.receiverId.toString() === userIdStr;
    if (!isSender && !isReceiver) {
      return res.status(403).json({ message: 'Not authorized to send messages in this conversation' });
    }

    if (!ACTIVE_EXCHANGE_STATUSES.includes(request.status)) {
      return res.status(400).json({ message: 'Can only send messages for accepted requests' });
    }

    const receiverId = isSender ? request.receiverId : request.senderId;
    if (await Block.isBlockedEitherWay(req.user._id, receiverId)) {
      return res.status(403).json({ message: 'Messaging is unavailable with this user' });
    }

    const sanitizedAttachment =
      attachment && typeof attachment === 'object'
        ? {
            url: attachment.url,
            name: attachment.name,
            size: attachment.size,
            type: attachment.type,
          }
        : null;

    const message = new Message({
      senderId: req.user._id,
      receiverId,
      requestId,
      content,
      messageType,
      attachment: sanitizedAttachment,
      timestamp: new Date(),
    });

    await message.save();
    await message.populate('senderId', 'name avatar');

    const notification = await Notification.create({
      userId: receiverId,
      type: 'message',
      title: 'New Message',
      message: `New message from ${req.user.name}`,
      data: { requestId: request._id, userId: req.user._id, messageId: message._id },
    });

    const io = getIO();
    io?.to(`chat_${requestId}`).emit('new_message', message);
    io?.to(`user_${receiverId}`).emit('notification', {
      type: 'message',
      notification,
      message: `New message from ${req.user.name}`,
      data: { requestId, senderId: userIdStr, messageId: message._id },
    });

    res.status(201).json({
      message: 'Message sent successfully',
      data: message,
    });
  } catch (error) {
    logger.error({ err: error }, 'Send message error');
    res.status(500).json({ message: 'Error sending message' });
  }
});

// Edit own message
router.put(
  '/:messageId',
  authenticate,
  validateObjectId('messageId'),
  [body('content').isString().trim().isLength({ min: 1, max: 1000 }), handleValidation],
  async (req, res) => {
    try {
      const updated = await Message.findOneAndUpdate(
        { _id: req.params.messageId, senderId: req.user._id },
        { $set: { content: req.body.content, isEdited: true, editedAt: new Date() } },
        { returnDocument: 'after' }
      ).populate('senderId', 'name avatar');

      if (!updated) {
        return res.status(404).json({ message: 'Message not found or not authorized' });
      }

      getIO()?.to(`chat_${updated.requestId}`).emit('message_updated', updated);
      res.json({ message: 'Message updated', data: updated });
    } catch (error) {
      logger.error({ err: error }, 'Edit message error');
      res.status(500).json({ message: 'Error editing message' });
    }
  }
);

// Delete own message
router.delete('/:messageId', authenticate, validateObjectId('messageId'), async (req, res) => {
  try {
    const deleted = await Message.findOneAndDelete({
      _id: req.params.messageId,
      senderId: req.user._id,
    });

    if (!deleted) {
      return res.status(404).json({ message: 'Message not found or not authorized' });
    }

    getIO()?.to(`chat_${deleted.requestId}`).emit('message_deleted', {
      messageId: deleted._id,
      requestId: deleted.requestId,
    });

    res.json({ message: 'Message deleted' });
  } catch (error) {
    logger.error({ err: error }, 'Delete message error');
    res.status(500).json({ message: 'Error deleting message' });
  }
});

// Mark messages as read (emits read receipt to chat room)
router.put('/read/:requestId', authenticate, validateObjectId('requestId'), async (req, res) => {
  try {
    const { requestId } = req.params;

    const request = await SkillExchangeRequest.findById(requestId);
    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const userIdStr = req.user._id.toString();
    if (request.senderId.toString() !== userIdStr && request.receiverId.toString() !== userIdStr) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const readAt = new Date();
    const result = await Message.updateMany(
      { requestId, receiverId: req.user._id, isRead: false },
      { $set: { isRead: true, readAt } }
    );

    if (result.modifiedCount > 0) {
      getIO()?.to(`chat_${requestId}`).emit('messages_read', {
        requestId,
        readerId: userIdStr,
        readAt,
      });
    }

    res.json({ message: 'Messages marked as read', updated: result.modifiedCount });
  } catch (error) {
    logger.error({ err: error }, 'Mark messages as read error');
    res.status(500).json({ message: 'Error marking messages as read' });
  }
});

// Get unread message count
router.get('/unread/count', authenticate, async (req, res) => {
  try {
    const unreadCount = await Message.countDocuments({
      receiverId: req.user._id,
      isRead: false,
    });

    res.json({ unreadCount });
  } catch (error) {
    logger.error({ err: error }, 'Get unread count error');
    res.status(500).json({ message: 'Error fetching unread count' });
  }
});

export default router;