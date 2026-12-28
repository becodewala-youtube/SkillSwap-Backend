import express from 'express';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Skill from '../models/Skill.js';
import Notification from '../models/Notification.js';
import Block from '../models/Block.js';
import { authenticate } from '../middleware/auth.js';
import {
  validateAcceptRequest,
  validateObjectId,
  validatePagination,
  validateReason,
  validateRequestStatusQuery,
  validateSkillRequest,
} from '../middleware/validation.js';
import { getIO } from '../socket/io.js';
import { logger } from '../utils/logger.js';

const router = express.Router();

// Send skill exchange request
router.post('/', authenticate, validateSkillRequest, async (req, res) => {
  try {
    const { receiverSkillId, senderSkillId, message, scheduledDate, duration, meetingType } = req.body;

    const [receiverSkill, senderSkill] = await Promise.all([
      Skill.findById(receiverSkillId).populate('userId'),
      Skill.findById(senderSkillId),
    ]);

    if (!receiverSkill || !receiverSkill.isActive || !receiverSkill.userId || !receiverSkill.userId.isActive) {
      return res.status(404).json({ message: 'Receiver skill not found' });
    }

    if (!senderSkill || !senderSkill.isActive || senderSkill.userId.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Invalid sender skill' });
    }

    const receiverId = receiverSkill.userId._id;
    if (receiverId.toString() === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot send request to yourself' });
    }

    if (await Block.isBlockedEitherWay(req.user._id, receiverId)) {
      return res.status(403).json({ message: 'Cannot send a request to this user' });
    }

    const pairKey = SkillExchangeRequest.buildPairKey(
      req.user._id,
      receiverId,
      senderSkillId,
      receiverSkillId
    );

    const existingRequest = await SkillExchangeRequest.findOne({ pairKey, status: 'pending' });
    if (existingRequest) {
      return res.status(409).json({ message: 'A pending request already exists for this skill exchange' });
    }

    const exchangeRequest = new SkillExchangeRequest({
      senderId: req.user._id,
      receiverId,
      senderSkillId,
      receiverSkillId,
      message,
      scheduledDate,
      duration,
      meetingType,
      pairKey,
    });

    await exchangeRequest.save();

    await exchangeRequest.populate([
      { path: 'senderId', select: 'name avatar' },
      { path: 'receiverId', select: 'name avatar' },
      { path: 'senderSkillId', select: 'title category' },
      { path: 'receiverSkillId', select: 'title category' },
    ]);

    const notification = await Notification.create({
      userId: receiverId,
      type: 'skill_request',
      title: 'New Skill Exchange Request',
      message: `${req.user.name} wants to exchange their ${senderSkill.title} skill for your ${receiverSkill.title} skill`,
      data: { requestId: exchangeRequest._id, userId: req.user._id },
    });

    getIO()?.to(`user_${receiverId}`).emit('notification', {
      type: 'skill_request',
      notification,
      request: exchangeRequest,
    });

    res.status(201).json({
      message: 'Skill exchange request sent successfully',
      request: exchangeRequest,
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: 'A pending request already exists for this skill exchange' });
    }
    console.error('Send request error:', error);
    res.status(500).json({ message: 'Error sending skill exchange request' });
  }
});

// Get sent requests
router.get('/sent', authenticate, validatePagination, validateRequestStatusQuery, async (req, res) => {
  try {
    const page = req.query.page || 1;
    const limit = req.query.limit || 10;
    const { status } = req.query;
    const skip = (page - 1) * limit;

    const query = { senderId: req.user._id };
    if (status) {
      query.status = status;
    }

    const [requests, total] = await Promise.all([
      SkillExchangeRequest.find(query)
        .populate('receiverId', 'name avatar')
        .populate('senderSkillId', 'title category')
        .populate('receiverSkillId', 'title category')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      SkillExchangeRequest.countDocuments(query),
    ]);

    res.json({
      requests,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('Get sent requests error:', error);
    res.status(500).json({ message: 'Error fetching sent requests' });
  }
});

// Get received requests
router.get('/received', authenticate, validatePagination, validateRequestStatusQuery, async (req, res) => {
  try {
    const page = req.query.page || 1;
    const limit = req.query.limit || 10;
    const { status } = req.query;
    const skip = (page - 1) * limit;

    const query = { receiverId: req.user._id };
    if (status) {
      query.status = status;
    }

    const [requests, total] = await Promise.all([
      SkillExchangeRequest.find(query)
        .populate('senderId', 'name avatar')
        .populate('senderSkillId', 'title category')
        .populate('receiverSkillId', 'title category')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      SkillExchangeRequest.countDocuments(query),
    ]);

    res.json({
      requests,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('Get received requests error:', error);
    res.status(500).json({ message: 'Error fetching received requests' });
  }
});

// Get request by ID
router.get('/:requestId', authenticate, validateObjectId('requestId'), async (req, res) => {
  try {
    const { requestId } = req.params;

    const request = await SkillExchangeRequest.findById(requestId)
      .populate('senderId', 'name avatar email')
      .populate('receiverId', 'name avatar email')
      .populate('senderSkillId')
      .populate('receiverSkillId');

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const isAuthorized =
      request.senderId._id.toString() === req.user._id.toString() ||
      request.receiverId._id.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to view this request' });
    }

    const requestObj = request.toObject();
    if (!['accepted', 'completed'].includes(requestObj.status)) {
      if (requestObj.senderId && requestObj.senderId._id.toString() !== req.user._id.toString()) {
        delete requestObj.senderId.email;
      }
      if (requestObj.receiverId && requestObj.receiverId._id.toString() !== req.user._id.toString()) {
        delete requestObj.receiverId.email;
      }
    }

    res.json({ request: requestObj });
  } catch (error) {
    console.error('Get request error:', error);
    res.status(500).json({ message: 'Error fetching request' });
  }
});

// Accept request (atomic transition)
router.put('/:requestId/accept', authenticate, validateObjectId('requestId'), validateAcceptRequest, async (req, res) => {
  try {
    const { requestId } = req.params;
    const { scheduledDate, meetingDetails } = req.body;

    const existing = await SkillExchangeRequest.findById(requestId);
    if (!existing) {
      return res.status(404).json({ message: 'Request not found' });
    }
    if (existing.receiverId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized to accept this request' });
    }

    const updates = { status: 'accepted' };
    if (scheduledDate) updates.scheduledDate = scheduledDate;
    if (meetingDetails) {
      updates.meetingDetails = {
        platform: meetingDetails.platform,
        link: meetingDetails.link,
        location: meetingDetails.location,
        notes: meetingDetails.notes,
      };
    }

    const request = await SkillExchangeRequest.findOneAndUpdate(
      { _id: requestId, receiverId: req.user._id, status: 'pending' },
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    )
      .populate('senderId', 'name avatar')
      .populate('receiverId', 'name avatar');

    if (!request) {
      return res.status(409).json({ message: 'Request is no longer pending' });
    }

    const notification = await Notification.create({
      userId: request.senderId._id,
      type: 'request_accepted',
      title: 'Request Accepted',
      message: `${req.user.name} accepted your skill exchange request`,
      data: { requestId: request._id, userId: req.user._id },
    });

    getIO()?.to(`user_${request.senderId._id}`).emit('notification', {
      type: 'request_accepted',
      notification,
      request,
    });

    res.json({ message: 'Request accepted successfully', request });
  } catch (error) {
    console.error('Accept request error:', error);
    res.status(500).json({ message: 'Error accepting request' });
  }
});

// Reject request (atomic transition)
router.put('/:requestId/reject', authenticate, validateObjectId('requestId'), validateReason, async (req, res) => {
  try {
    const { requestId } = req.params;
    const { reason } = req.body;

    const existing = await SkillExchangeRequest.findById(requestId);
    if (!existing) {
      return res.status(404).json({ message: 'Request not found' });
    }
    if (existing.receiverId.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized to reject this request' });
    }

    const updates = { status: 'rejected' };
    if (reason) updates.cancellationReason = reason;

    const request = await SkillExchangeRequest.findOneAndUpdate(
      { _id: requestId, receiverId: req.user._id, status: 'pending' },
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    )
      .populate('senderId', 'name avatar')
      .populate('receiverId', 'name avatar');

    if (!request) {
      return res.status(409).json({ message: 'Request is no longer pending' });
    }

    const notification = await Notification.create({
      userId: request.senderId._id,
      type: 'request_rejected',
      title: 'Request Rejected',
      message: `${req.user.name} rejected your skill exchange request`,
      data: { requestId: request._id, userId: req.user._id },
    });

    getIO()?.to(`user_${request.senderId._id}`).emit('notification', {
      type: 'request_rejected',
      notification,
      request,
    });

    res.json({ message: 'Request rejected successfully', request });
  } catch (error) {
    console.error('Reject request error:', error);
    res.status(500).json({ message: 'Error rejecting request' });
  }
});

// Complete request (mutual confirmation before incrementing exchangeCount & unlocking reviews)
router.put('/:requestId/complete', authenticate, validateObjectId('requestId'), async (req, res) => {
  try {
    const { requestId } = req.params;

    const existing = await SkillExchangeRequest.findById(requestId);
    if (!existing) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const userIdStr = req.user._id.toString();
    const isSender = existing.senderId.toString() === userIdStr;
    const isReceiver = existing.receiverId.toString() === userIdStr;
    if (!isSender && !isReceiver) {
      return res.status(403).json({ message: 'Not authorized to complete this request' });
    }

    if (existing.status !== 'accepted') {
      return res.status(409).json({ message: 'Request must be accepted and not already completed' });
    }

    const selfField = isSender ? 'senderConfirmedCompleted' : 'receiverConfirmedCompleted';
    const otherField = isSender ? 'receiverConfirmedCompleted' : 'senderConfirmedCompleted';
    const otherUserId = isSender ? existing.receiverId : existing.senderId;

    if (existing[selfField] && !existing[otherField]) {
      return res.json({
        message: 'Completion already recorded. Waiting for the other party to confirm.',
        awaitingConfirmation: true,
        request: existing,
      });
    }

    // Step 1: mark caller's confirmation atomically
    await SkillExchangeRequest.updateOne(
      { _id: requestId, status: 'accepted' },
      { $set: { [selfField]: true } }
    );

    // Step 2: finalize atomically only if BOTH sides have now confirmed
    const finalized = await SkillExchangeRequest.findOneAndUpdate(
      {
        _id: requestId,
        status: 'accepted',
        [selfField]: true,
        [otherField]: true,
      },
      { $set: { status: 'completed', completedAt: new Date() } },
      { returnDocument: 'after' }
    );

    if (!finalized) {
      const updated = await SkillExchangeRequest.findById(requestId);
      const notification = await Notification.create({
        userId: otherUserId,
        type: 'request_completed',
        title: 'Completion Confirmation Requested',
        message: `${req.user.name} marked your skill exchange as completed. Please confirm to finish.`,
        data: { requestId: updated._id, userId: req.user._id },
      });

      getIO()?.to(`user_${otherUserId}`).emit('notification', {
        type: 'request_completed',
        notification,
        request: updated,
      });

      return res.json({
        message: 'Completion recorded. Waiting for the other party to confirm.',
        awaitingConfirmation: true,
        request: updated,
      });
    }

    await Promise.all([
      Skill.findByIdAndUpdate(finalized.senderSkillId, { $inc: { exchangeCount: 1 } }),
      Skill.findByIdAndUpdate(finalized.receiverSkillId, { $inc: { exchangeCount: 1 } }),
    ]);

    const notification = await Notification.create({
      userId: otherUserId,
      type: 'request_completed',
      title: 'Exchange Completed',
      message: `Your skill exchange with ${req.user.name} is now mutually completed!`,
      data: { requestId: finalized._id, userId: req.user._id },
    });

    getIO()?.to(`user_${otherUserId}`).emit('notification', {
      type: 'request_completed',
      notification,
      request: finalized,
    });

    res.json({
      message: 'Request completed successfully',
      awaitingConfirmation: false,
      request: finalized,
    });
  } catch (error) {
    logger.error({ err: error }, 'Complete request error');
    res.status(500).json({ message: 'Error completing request' });
  }
});

// Cancel request (atomic transition)
router.put('/:requestId/cancel', authenticate, validateObjectId('requestId'), validateReason, async (req, res) => {
  try {
    const { requestId } = req.params;
    const { reason } = req.body;

    const existing = await SkillExchangeRequest.findById(requestId);
    if (!existing) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const isAuthorized =
      existing.senderId.toString() === req.user._id.toString() ||
      existing.receiverId.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to cancel this request' });
    }

    const updates = { status: 'cancelled', cancelledBy: req.user._id };
    if (reason) updates.cancellationReason = reason;

    const request = await SkillExchangeRequest.findOneAndUpdate(
      {
        _id: requestId,
        status: { $in: ['pending', 'accepted'] },
        $or: [{ senderId: req.user._id }, { receiverId: req.user._id }],
      },
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    )
      .populate('senderId', 'name avatar')
      .populate('receiverId', 'name avatar');

    if (!request) {
      return res.status(409).json({ message: 'Cannot cancel this request' });
    }

    const otherUserId =
      request.senderId._id.toString() === req.user._id.toString()
        ? request.receiverId._id
        : request.senderId._id;

    const notification = await Notification.create({
      userId: otherUserId,
      type: 'request_cancelled',
      title: 'Request Cancelled',
      message: `${req.user.name} cancelled the skill exchange request`,
      data: { requestId: request._id, userId: req.user._id },
    });

    getIO()?.to(`user_${otherUserId}`).emit('notification', {
      type: 'request_cancelled',
      notification,
      request,
    });

    res.json({ message: 'Request cancelled successfully', request });
  } catch (error) {
    console.error('Cancel request error:', error);
    res.status(500).json({ message: 'Error cancelling request' });
  }
});

export default router;