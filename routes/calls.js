import express from 'express';
import CallLog from '../models/CallLog.js';
import { authenticate } from '../middleware/auth.js';
import { validatePagination } from '../middleware/validation.js';
import { asyncHandler } from '../utils/errors.js';

const router = express.Router();

// Provide STUN/TURN ICE configuration from environment (never fabricates TURN credentials)
router.get('/ice-servers', authenticate, (req, res) => {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  if (process.env.TURN_URL) {
    const turnServer = { urls: process.env.TURN_URL };
    if (process.env.TURN_USERNAME) turnServer.username = process.env.TURN_USERNAME;
    if (process.env.TURN_CREDENTIAL) turnServer.credential = process.env.TURN_CREDENTIAL;
    iceServers.push(turnServer);
  }

  res.json({ iceServers });
});

// Get call history for current user
router.get('/history', authenticate, validatePagination, asyncHandler(async (req, res) => {
  const page = req.query.page || 1;
  const limit = req.query.limit || 20;
  const skip = (page - 1) * limit;

  const query = {
    $or: [{ callerId: req.user._id }, { calleeId: req.user._id }],
  };

  const [calls, total] = await Promise.all([
    CallLog.find(query)
      .populate('callerId', 'name avatar')
      .populate('calleeId', 'name avatar')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    CallLog.countDocuments(query),
  ]);

  res.json({
    calls,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
}));

export default router;
