import express from 'express';
import Message from '../models/Message.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import { authenticate } from '../middleware/auth.js';
import {
  validateMessage,
  validateObjectId,
  validatePagination,
} from '../middleware/validation.js';

const router = express.Router();

// Get messages for a request
router.get('/request/:requestId', authenticate, validateObjectId('requestId'), validatePagination, async (req, res) => {
  try {
    const { requestId } = req.params;
    const page = req.query.page || 1;
    const limit = req.query.limit || 50;

    // Check if user is part of the request
    const request = await SkillExchangeRequest.findById(requestId);
    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const isAuthorized = request.senderId.toString() === req.user._id.toString() ||
                        request.receiverId.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to view these messages' });
    }

    const skip = (page - 1) * limit;

    const [messages, total] = await Promise.all([
      Message.find({ requestId })
        .populate('senderId', 'name avatar')
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      Message.countDocuments({ requestId })
    ]);

    // Mark messages as read for the current user
    await Message.updateMany(
      { 
        requestId,
        receiverId: req.user._id,
        isRead: false
      },
      { 
        isRead: true,
        readAt: new Date()
      }
    );

    res.json({
      messages: messages.reverse(), // Reverse to show oldest first
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({ message: 'Error fetching messages' });
  }
});

// Get user's conversations
router.get('/conversations', authenticate, async (req, res) => {
  try {
    // Get all requests where user is involved and accepted
    const requests = await SkillExchangeRequest.find({
      $or: [
        { senderId: req.user._id },
        { receiverId: req.user._id }
      ],
      status: { $in: ['accepted', 'completed'] }
    })
    .populate('senderId', 'name avatar')
    .populate('receiverId', 'name avatar')
    .populate('senderSkillId', 'title')
    .populate('receiverSkillId', 'title')
    .sort({ updatedAt: -1 });

    // Get last message for each conversation
    const conversations = await Promise.all(
      requests.map(async (request) => {
        const lastMessage = await Message.findOne({ requestId: request._id })
          .sort({ timestamp: -1 })
          .populate('senderId', 'name avatar');

        const unreadCount = await Message.countDocuments({
          requestId: request._id,
          receiverId: req.user._id,
          isRead: false
        });

        // Determine the other user
        const otherUser = request.senderId._id.toString() === req.user._id.toString()
          ? request.receiverId
          : request.senderId;

        return {
          request,
          lastMessage,
          unreadCount,
          otherUser
        };
      })
    );

    // Sort by last message timestamp
    conversations.sort((a, b) => {
      const aTime = a.lastMessage ? a.lastMessage.timestamp : a.request.updatedAt;
      const bTime = b.lastMessage ? b.lastMessage.timestamp : b.request.updatedAt;
      return new Date(bTime) - new Date(aTime);
    });

    res.json({ conversations });
  } catch (error) {
    console.error('Get conversations error:', error);
    res.status(500).json({ message: 'Error fetching conversations' });
  }
});

// Send message (HTTP endpoint for backup)
router.post('/', authenticate, validateMessage, async (req, res) => {
  try {
    const { requestId, content, messageType = 'text', attachment } = req.body;

    // Validate request
    const request = await SkillExchangeRequest.findById(requestId);
    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    // Check authorization
    const isAuthorized = request.senderId.toString() === req.user._id.toString() ||
                        request.receiverId.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to send messages in this conversation' });
    }

    // Check if request is accepted
    if (!['accepted', 'completed'].includes(request.status)) {
      return res.status(400).json({ message: 'Can only send messages for accepted requests' });
    }

    // Determine receiver
    const receiverId = request.senderId.toString() === req.user._id.toString()
      ? request.receiverId
      : request.senderId;

    const sanitizedAttachment =
      attachment && typeof attachment === 'object'
        ? {
            url: attachment.url,
            name: attachment.name,
            size: attachment.size,
            type: attachment.type,
          }
        : null;

    // Create message
    const message = new Message({
      senderId: req.user._id,
      receiverId,
      requestId,
      content,
      messageType,
      attachment: sanitizedAttachment,
      timestamp: new Date()
    });

    await message.save();
    await message.populate('senderId', 'name avatar');

    res.status(201).json({
      message: 'Message sent successfully',
      data: message
    });
  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ message: 'Error sending message' });
  }
});

// Mark messages as read
router.put('/read/:requestId', authenticate, validateObjectId('requestId'), async (req, res) => {
  try {
    const { requestId } = req.params;

    // Check if user is part of the request
    const request = await SkillExchangeRequest.findById(requestId);
    if (!request) {
      return res.status(404).json({ message: 'Request not found' });
    }

    const isAuthorized = request.senderId.toString() === req.user._id.toString() ||
                        request.receiverId.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    // Mark messages as read
    await Message.updateMany(
      { 
        requestId,
        receiverId: req.user._id,
        isRead: false
      },
      { 
        isRead: true,
        readAt: new Date()
      }
    );

    res.json({ message: 'Messages marked as read' });
  } catch (error) {
    console.error('Mark messages as read error:', error);
    res.status(500).json({ message: 'Error marking messages as read' });
  }
});

// Get unread message count
router.get('/unread/count', authenticate, async (req, res) => {
  try {
    const unreadCount = await Message.countDocuments({
      receiverId: req.user._id,
      isRead: false
    });

    res.json({ unreadCount });
  } catch (error) {
    console.error('Get unread count error:', error);
    res.status(500).json({ message: 'Error fetching unread count' });
  }
});

export default router;