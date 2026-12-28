import express from 'express';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Skill from '../models/Skill.js';
import User from '../models/User.js';
import Notification from '../models/Notification.js';
import { authenticate } from '../middleware/auth.js';
import { validateSkillRequest, validatePagination } from '../middleware/validation.js';
import { getIO } from '../socket/io.js';

const router = express.Router();

// Send skill exchange request
router.post('/', authenticate, validateSkillRequest, async (req, res) => {
  try {
    const { receiverSkillId, senderSkillId, message, scheduledDate, duration, meetingType } = req.body;

    // Validate skills exist and are active
    const [receiverSkill, senderSkill] = await Promise.all([
      Skill.findById(receiverSkillId).populate('userId'),
      Skill.findById(senderSkillId)
    ]);

    if (!receiverSkill || !receiverSkill.isActive || !receiverSkill.userId || !receiverSkill.userId.isActive) {
      return res.status(404).json({ message: 'Receiver skill not found' });
    }

    if (!senderSkill || !senderSkill.isActive || senderSkill.userId.toString() !== req.user._id.toString()) {
      return res.status(404).json({ message: 'Invalid sender skill' });
    }

    const receiverId = receiverSkill.userId._id;

    // Prevent self-requests
    if (receiverId.toString() === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot send request to yourself' });
    }

    // Check for existing pending request
    const existingRequest = await SkillExchangeRequest.findOne({
      senderId: req.user._id,
      receiverId,
      senderSkillId,
      receiverSkillId,
      status: 'pending'
    });

    if (existingRequest) {
      return res.status(400).json({ message: 'You already have a pending request for this skill exchange' });
    }

    // Create request
    const exchangeRequest = new SkillExchangeRequest({
      senderId: req.user._id,
      receiverId,
      senderSkillId,
      receiverSkillId,
      message,
      scheduledDate,
      duration,
      meetingType
    });

    await exchangeRequest.save();

    // Populate request data
    await exchangeRequest.populate([
      { path: 'senderId', select: 'name avatar' },
      { path: 'receiverId', select: 'name avatar' },
      { path: 'senderSkillId', select: 'title category' },
      { path: 'receiverSkillId', select: 'title category' }
    ]);

    // Create notification
    const notification = await Notification.create({
      userId: receiverId,
      type: 'skill_request',
      title: 'New Skill Exchange Request',
      message: `${req.user.name} wants to exchange their ${senderSkill.title} skill for your ${receiverSkill.title} skill`,
      data: { requestId: exchangeRequest._id, userId: req.user._id }
    });

    // Send real-time notification
    getIO()?.to(`user_${receiverId}`).emit('notification', {
      type: 'skill_request',
      notification,
      request: exchangeRequest
    });

    res.status(201).json({
      message: 'Skill exchange request sent successfully',
      request: exchangeRequest
    });
  } catch (error) {
    console.error('Send request error:', error);
    res.status(500).json({ message: 'Error sending skill exchange request' });
  }
});

// Get sent requests
router.get('/sent', authenticate, validatePagination, async (req, res) => {
  try {
    const { page = 1, limit = 10, status } = req.query;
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
        .limit(parseInt(limit)),
      SkillExchangeRequest.countDocuments(query)
    ]);

    res.json({
      requests,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get sent requests error:', error);
    res.status(500).json({ message: 'Error fetching sent requests' });
  }
});

// Get received requests
router.get('/received', authenticate, validatePagination, async (req, res) => {
  try {
    const { page = 1, limit = 10, status } = req.query;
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
        .limit(parseInt(limit)),
      SkillExchangeRequest.countDocuments(query)
    ]);

    res.json({
      requests,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get received requests error:', error);
    res.status(500).json({ message: 'Error fetching received requests' });
  }
});

// Get request by ID
router.get('/:requestId', authenticate, async (req, res) => {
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

    // Check authorization
    const isAuthorized = request.senderId._id.toString() === req.user._id.toString() ||
                        request.receiverId._id.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to view this request' });
    }

    res.json({ request });
  } catch (error) {
    console.error('Get request error:', error);
    res.status(500).json({ message: 'Error fetching request' });
  }
});

// Accept request
router.put('/:requestId/accept', authenticate, async (req, res) => {
  try {
    const { requestId } = req.params;
    const { scheduledDate, meetingDetails } = req.body;

    const request = await SkillExchangeRequest.findById(requestId)
      .populate('senderId', 'name avatar')
      .populate('receiverId', 'name avatar');

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    // Check authorization
    if (request.receiverId._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized to accept this request' });
    }

    if (request.status !== 'pending') {
      return res.status(400).json({ message: 'Request is not pending' });
    }

    // Update request
    request.status = 'accepted';
    if (scheduledDate) request.scheduledDate = scheduledDate;
    if (meetingDetails) request.meetingDetails = meetingDetails;
    await request.save();

    // Create notification for sender
    const notification = await Notification.create({
      userId: request.senderId._id,
      type: 'request_accepted',
      title: 'Request Accepted',
      message: `${req.user.name} accepted your skill exchange request`,
      data: { requestId: request._id, userId: req.user._id }
    });

    // Send real-time notification
    getIO()?.to(`user_${request.senderId._id}`).emit('notification', {
      type: 'request_accepted',
      notification,
      request
    });

    res.json({
      message: 'Request accepted successfully',
      request
    });
  } catch (error) {
    console.error('Accept request error:', error);
    res.status(500).json({ message: 'Error accepting request' });
  }
});

// Reject request
router.put('/:requestId/reject', authenticate, async (req, res) => {
  try {
    const { requestId } = req.params;
    const { reason } = req.body;

    const request = await SkillExchangeRequest.findById(requestId)
      .populate('senderId', 'name avatar')
      .populate('receiverId', 'name avatar');

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    // Check authorization
    if (request.receiverId._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized to reject this request' });
    }

    if (request.status !== 'pending') {
      return res.status(400).json({ message: 'Request is not pending' });
    }

    // Update request
    request.status = 'rejected';
    if (reason) request.cancellationReason = reason;
    await request.save();

    // Create notification for sender
    const notification = await Notification.create({
      userId: request.senderId._id,
      type: 'request_rejected',
      title: 'Request Rejected',
      message: `${req.user.name} rejected your skill exchange request`,
      data: { requestId: request._id, userId: req.user._id }
    });

    // Send real-time notification
    getIO()?.to(`user_${request.senderId._id}`).emit('notification', {
      type: 'request_rejected',
      notification,
      request
    });

    res.json({
      message: 'Request rejected successfully',
      request
    });
  } catch (error) {
    console.error('Reject request error:', error);
    res.status(500).json({ message: 'Error rejecting request' });
  }
});

// Complete request
router.put('/:requestId/complete', authenticate, async (req, res) => {
  try {
    const { requestId } = req.params;

    const request = await SkillExchangeRequest.findById(requestId);

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    // Check authorization
    const isAuthorized = request.senderId.toString() === req.user._id.toString() ||
                        request.receiverId.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to complete this request' });
    }

    if (request.status !== 'accepted') {
      return res.status(400).json({ message: 'Request must be accepted to complete' });
    }

    // Update request
    request.status = 'completed';
    request.completedAt = new Date();
    await request.save();

    // Update skill exchange counts
    await Promise.all([
      Skill.findByIdAndUpdate(request.senderSkillId, { $inc: { exchangeCount: 1 } }),
      Skill.findByIdAndUpdate(request.receiverSkillId, { $inc: { exchangeCount: 1 } })
    ]);

    // Create notifications for both users
    const otherUserId = request.senderId.toString() === req.user._id.toString() 
      ? request.receiverId 
      : request.senderId;

    const notification = await Notification.create({
      userId: otherUserId,
      type: 'request_completed',
      title: 'Exchange Completed',
      message: `${req.user.name} marked your skill exchange as completed`,
      data: { requestId: request._id, userId: req.user._id }
    });

    // Send real-time notification
    getIO()?.to(`user_${otherUserId}`).emit('notification', {
      type: 'request_completed',
      notification,
      request
    });

    res.json({
      message: 'Request completed successfully',
      request
    });
  } catch (error) {
    console.error('Complete request error:', error);
    res.status(500).json({ message: 'Error completing request' });
  }
});

// Cancel request
router.put('/:requestId/cancel', authenticate, async (req, res) => {
  try {
    const { requestId } = req.params;
    const { reason } = req.body;

    const request = await SkillExchangeRequest.findById(requestId)
      .populate('senderId', 'name avatar')
      .populate('receiverId', 'name avatar');

    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    // Check authorization
    const isAuthorized = request.senderId._id.toString() === req.user._id.toString() ||
                        request.receiverId._id.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to cancel this request' });
    }

    if (!['pending', 'accepted'].includes(request.status)) {
      return res.status(400).json({ message: 'Cannot cancel this request' });
    }

    // Update request
    request.status = 'cancelled';
    request.cancelledBy = req.user._id;
    if (reason) request.cancellationReason = reason;
    await request.save();

    // Create notification for the other user
    const otherUserId = request.senderId._id.toString() === req.user._id.toString() 
      ? request.receiverId._id 
      : request.senderId._id;

    const notification = await Notification.create({
      userId: otherUserId,
      type: 'request_cancelled',
      title: 'Request Cancelled',
      message: `${req.user.name} cancelled the skill exchange request`,
      data: { requestId: request._id, userId: req.user._id }
    });

    // Send real-time notification
    getIO()?.to(`user_${otherUserId}`).emit('notification', {
      type: 'request_cancelled',
      notification,
      request
    });

    res.json({
      message: 'Request cancelled successfully',
      request
    });
  } catch (error) {
    console.error('Cancel request error:', error);
    res.status(500).json({ message: 'Error cancelling request' });
  }
});

export default router;