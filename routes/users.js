import express from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Skill from '../models/Skill.js';
import Review from '../models/Review.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Notification from '../models/Notification.js';
import Follow from '../models/Follow.js';
import Block from '../models/Block.js';
import Report from '../models/Report.js';
import RefreshToken from '../models/RefreshToken.js';
import Upload from '../models/Upload.js';
import Message from '../models/Message.js';
import { deleteFromCloudinary } from '../config/cloudinary.js';
import { authenticate } from '../middleware/auth.js';
import {
  validateEndorsement,
  validateObjectId,
  validatePagination,
  validateReason,
  validateUpdateProfile,
} from '../middleware/validation.js';
import { escapeRegex } from '../utils/sanitize.js';
import { logger } from '../utils/logger.js';
import { getIO } from '../socket/io.js';

const router = express.Router();

// Get blocked users for current account
router.get('/me/blocked', authenticate, async (req, res) => {
  try {
    const blocks = await Block.find({ blockerId: req.user._id })
      .populate('blockedId', 'name avatar')
      .sort({ createdAt: -1 });
    res.json({ blockedUsers: blocks.map((b) => ({ _id: b.blockedId?._id, name: b.blockedId?.name, avatar: b.blockedId?.avatar, blockedAt: b.createdAt })) });
  } catch (error) {
    logger.error({ err: error }, 'Get blocked users error');
    res.status(500).json({ message: 'Error fetching blocked users' });
  }
});

// Export current user's data (GDPR data portability baseline)
router.get('/me/export', authenticate, async (req, res) => {
  try {
    const userId = req.user._id;
    const [user, skills, requests, messages, reviews, notifications, following, followers] =
      await Promise.all([
        User.findById(userId),
        Skill.find({ userId }),
        SkillExchangeRequest.find({ $or: [{ senderId: userId }, { receiverId: userId }] }),
        Message.find({ $or: [{ senderId: userId }, { receiverId: userId }] }),
        Review.find({ $or: [{ reviewerId: userId }, { reviewedUserId: userId }] }),
        Notification.find({ userId }),
        Follow.find({ followerId: userId }).select('followingId createdAt'),
        Follow.find({ followingId: userId }).select('followerId createdAt'),
      ]);

    res.json({
      exportedAt: new Date().toISOString(),
      user: user?.getAuthProfile(),
      skills,
      requests,
      messages,
      reviews,
      notifications,
      following,
      followers,
    });
  } catch (error) {
    logger.error({ err: error }, 'Export user data error');
    res.status(500).json({ message: 'Error exporting user data' });
  }
});

// Delete / anonymize current account (GDPR right to erasure)
router.delete('/me', authenticate, async (req, res) => {
  try {
    const userId = req.user._id;

    // Best-effort Cloudinary cleanup
    const uploads = await Upload.find({ ownerId: userId });
    await Promise.allSettled(
      uploads.map((asset) =>
        deleteFromCloudinary(asset.publicId, {
          resourceType: asset.resourceType,
          deliveryType: asset.deliveryType,
        })
      )
    );
    await Upload.deleteMany({ ownerId: userId });

    // Cancel open exchange requests
    await SkillExchangeRequest.updateMany(
      {
        $or: [{ senderId: userId }, { receiverId: userId }],
        status: { $in: ['pending', 'accepted'] },
      },
      {
        $set: {
          status: 'cancelled',
          cancelledBy: userId,
          cancellationReason: 'Account deleted',
        },
      }
    );

    // Deactivate skills, revoke sessions, clear social edges
    await Promise.all([
      Skill.updateMany({ userId }, { $set: { isActive: false } }),
      RefreshToken.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } }),
      Follow.deleteMany({ $or: [{ followerId: userId }, { followingId: userId }] }),
      Block.deleteMany({ $or: [{ blockerId: userId }, { blockedId: userId }] }),
      Notification.deleteMany({ userId }),
    ]);

    // Anonymize PII while preserving referential integrity for historical records
    await User.findByIdAndUpdate(userId, {
      $set: {
        name: 'Deleted User',
        email: `deleted_${userId}@deleted.local`,
        avatar: '',
        avatarPublicId: null,
        bio: '',
        location: '',
        availability: [],
        skills: [],
        isActive: false,
        isVerified: false,
      },
      $unset: {
        password: 1,
        googleId: 1,
        verificationToken: 1,
        verificationTokenExpires: 1,
        resetPasswordToken: 1,
        resetPasswordExpires: 1,
        refreshToken: 1,
      },
    });

    res.json({ message: 'Account deleted successfully' });
  } catch (error) {
    logger.error({ err: error }, 'Delete account error');
    res.status(500).json({ message: 'Error deleting account' });
  }
});

// Get user profile
router.get('/:userId', validateObjectId('userId'), async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findById(userId).populate({
      path: 'skills',
      match: { isActive: true },
    });
    if (!user || !user.isActive) {
      return res.status(404).json({ message: 'User not found' });
    }

    const [reviews, followersCount, followingCount] = await Promise.all([
      Review.find({ reviewedUserId: userId, isPublic: true })
        .populate('reviewerId', 'name avatar')
        .populate('skillId', 'title')
        .sort({ createdAt: -1 })
        .limit(10),
      Follow.countDocuments({ followingId: userId }),
      Follow.countDocuments({ followerId: userId }),
    ]);

    res.json({
      user: { ...user.getPublicProfile(), followersCount, followingCount },
      reviews,
    });
  } catch (error) {
    logger.error({ err: error }, 'Get user profile error');
    res.status(500).json({ message: 'Error fetching user profile' });
  }
});

// Update user profile (merges nested preferences via dot-paths)
router.put('/profile', authenticate, validateUpdateProfile, async (req, res) => {
  try {
    const updates = {};
    for (const key of ['name', 'bio', 'location', 'availability']) {
      if (req.body[key] !== undefined) {
        updates[key] = req.body[key];
      }
    }

    if (req.body.preferences && typeof req.body.preferences === 'object') {
      for (const prefKey of ['darkMode', 'language', 'emailNotifications', 'pushNotifications']) {
        if (req.body.preferences[prefKey] !== undefined) {
          updates[`preferences.${prefKey}`] = req.body.preferences[prefKey];
        }
      }
    }

    const user = await User.findByIdAndUpdate(
      req.user._id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    );

    res.json({
      message: 'Profile updated successfully',
      user: user.getAuthProfile(),
    });
  } catch (error) {
    logger.error({ err: error }, 'Update profile error');
    res.status(500).json({ message: 'Error updating profile' });
  }
});

// Search users
router.get('/', validatePagination, async (req, res) => {
  try {
    const { q, location, skills, sortBy = 'rating' } = req.query;
    const page = req.query.page || 1;
    const limit = req.query.limit || 12;

    const query = { isActive: true };

    if (typeof q === 'string' && q.trim()) {
      const safeQ = escapeRegex(q.trim().slice(0, 100));
      query.$or = [
        { name: { $regex: safeQ, $options: 'i' } },
        { bio: { $regex: safeQ, $options: 'i' } },
      ];
    }

    if (typeof location === 'string' && location.trim()) {
      query.location = { $regex: escapeRegex(location.trim().slice(0, 100)), $options: 'i' };
    }

    if (skills !== undefined) {
      if (typeof skills !== 'string') {
        return res.status(400).json({ message: 'skills query parameter must be a comma-separated string' });
      }
      const skillIds = skills
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
      if (skillIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
        return res.status(400).json({ message: 'Invalid skill ID in skills filter' });
      }
      if (skillIds.length > 0) {
        query.skills = { $in: skillIds };
      }
    }

    let sort;
    switch (sortBy) {
      case 'newest':
        sort = { createdAt: -1 };
        break;
      case 'name':
        sort = { name: 1 };
        break;
      case 'rating':
      default:
        sort = { 'rating.average': -1, 'rating.count': -1 };
        break;
    }

    const skip = (page - 1) * limit;

    const [users, total] = await Promise.all([
      User.find(query)
        .populate({ path: 'skills', match: { isActive: true }, select: 'title category proficiency' })
        .sort(sort)
        .skip(skip)
        .limit(limit),
      User.countDocuments(query),
    ]);

    res.json({
      users: users.map((user) => user.getPublicProfile()),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    logger.error({ err: error }, 'Search users error');
    res.status(500).json({ message: 'Error searching users' });
  }
});

// Get user's dashboard data
router.get('/dashboard/stats', authenticate, async (req, res) => {
  try {
    const userId = req.user._id;

    const [
      skillsCount,
      sentRequests,
      receivedRequests,
      completedExchanges,
      recentReviews,
      unreadNotifications,
      followersCount,
      followingCount,
    ] = await Promise.all([
      Skill.countDocuments({ userId, isActive: true }),
      SkillExchangeRequest.countDocuments({ senderId: userId }),
      SkillExchangeRequest.countDocuments({ receiverId: userId }),
      SkillExchangeRequest.countDocuments({
        $or: [{ senderId: userId }, { receiverId: userId }],
        status: 'completed',
      }),
      Review.find({ reviewedUserId: userId, isPublic: true })
        .populate('reviewerId', 'name avatar')
        .sort({ createdAt: -1 })
        .limit(5),
      Notification.countDocuments({ userId, isRead: false }),
      Follow.countDocuments({ followingId: userId }),
      Follow.countDocuments({ followerId: userId }),
    ]);

    res.json({
      stats: {
        skillsCount,
        sentRequests,
        receivedRequests,
        completedExchanges,
        unreadNotifications,
        followersCount,
        followingCount,
        rating: req.user.rating,
      },
      recentReviews,
    });
  } catch (error) {
    logger.error({ err: error }, 'Get dashboard stats error');
    res.status(500).json({ message: 'Error fetching dashboard data' });
  }
});

// Endorse a user's skill
router.post(
  '/:userId/skills/:skillId/endorse',
  authenticate,
  validateObjectId('userId'),
  validateObjectId('skillId'),
  validateEndorsement,
  async (req, res) => {
    try {
      const { userId, skillId } = req.params;
      const { message = '' } = req.body;

      if (userId === req.user._id.toString()) {
        return res.status(400).json({ message: 'Cannot endorse your own skill' });
      }

      const completedExchange = await SkillExchangeRequest.findOne({
        status: 'completed',
        $or: [
          { senderId: req.user._id, receiverId: userId, receiverSkillId: skillId },
          { senderId: userId, receiverId: req.user._id, senderSkillId: skillId },
        ],
      }).select('_id');

      if (!completedExchange) {
        return res.status(403).json({
          message: 'You can only endorse a skill after completing an exchange for it',
        });
      }

      const skillExists = await Skill.findOne({ _id: skillId, userId, isActive: true });
      if (!skillExists) {
        return res.status(404).json({ message: 'Skill not found' });
      }

      const updatedSkill = await Skill.findOneAndUpdate(
        {
          _id: skillId,
          userId,
          isActive: true,
          'endorsements.userId': { $ne: req.user._id },
        },
        {
          $push: {
            endorsements: {
              userId: req.user._id,
              message,
              createdAt: new Date(),
            },
          },
        },
        { returnDocument: 'after' }
      );

      if (!updatedSkill) {
        return res.status(409).json({ message: 'You have already endorsed this skill' });
      }

      const notification = await Notification.create({
        userId,
        type: 'skill_endorsed',
        title: 'Skill Endorsed',
        message: `${req.user.name} endorsed your ${updatedSkill.title} skill`,
        data: { skillId, userId: req.user._id },
      });

      getIO()?.to(`user_${userId}`).emit('notification', {
        type: 'skill_endorsed',
        notification,
      });

      res.json({ message: 'Skill endorsed successfully' });
    } catch (error) {
      logger.error({ err: error }, 'Endorse skill error');
      res.status(500).json({ message: 'Error endorsing skill' });
    }
  }
);

// Real Follow / Unfollow / Followers / Following
router.post('/:userId/follow', authenticate, validateObjectId('userId'), async (req, res) => {
  try {
    const { userId } = req.params;
    if (userId === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot follow yourself' });
    }

    const [targetUser, blocked] = await Promise.all([
      User.findOne({ _id: userId, isActive: true }).select('_id'),
      Block.isBlockedEitherWay(req.user._id, userId),
    ]);

    if (!targetUser) {
      return res.status(404).json({ message: 'User not found' });
    }
    if (blocked) {
      return res.status(403).json({ message: 'Cannot follow this user' });
    }

    const existing = await Follow.findOne({ followerId: req.user._id, followingId: userId });
    if (existing) {
      return res.status(409).json({ message: 'Already following this user' });
    }

    await Follow.create({ followerId: req.user._id, followingId: userId });

    const notification = await Notification.create({
      userId,
      type: 'new_follower',
      title: 'New Follower',
      message: `${req.user.name} started following you`,
      data: { userId: req.user._id },
    });

    getIO()?.to(`user_${userId}`).emit('notification', {
      type: 'new_follower',
      notification,
    });

    res.status(201).json({ message: 'User followed successfully' });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: 'Already following this user' });
    }
    logger.error({ err: error }, 'Follow user error');
    res.status(500).json({ message: 'Error following user' });
  }
});

router.delete('/:userId/follow', authenticate, validateObjectId('userId'), async (req, res) => {
  try {
    const deleted = await Follow.findOneAndDelete({
      followerId: req.user._id,
      followingId: req.params.userId,
    });

    if (!deleted) {
      return res.status(404).json({ message: 'Not following this user' });
    }

    res.json({ message: 'User unfollowed successfully' });
  } catch (error) {
    logger.error({ err: error }, 'Unfollow user error');
    res.status(500).json({ message: 'Error unfollowing user' });
  }
});

router.get('/:userId/followers', validateObjectId('userId'), validatePagination, async (req, res) => {
  try {
    const page = req.query.page || 1;
    const limit = req.query.limit || 20;
    const skip = (page - 1) * limit;

    const [docs, total] = await Promise.all([
      Follow.find({ followingId: req.params.userId })
        .populate('followerId', 'name avatar bio rating')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Follow.countDocuments({ followingId: req.params.userId }),
    ]);

    res.json({
      followers: docs.map((d) => d.followerId).filter(Boolean),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    logger.error({ err: error }, 'Get followers error');
    res.status(500).json({ message: 'Error fetching followers' });
  }
});

router.get('/:userId/following', validateObjectId('userId'), validatePagination, async (req, res) => {
  try {
    const page = req.query.page || 1;
    const limit = req.query.limit || 20;
    const skip = (page - 1) * limit;

    const [docs, total] = await Promise.all([
      Follow.find({ followerId: req.params.userId })
        .populate('followingId', 'name avatar bio rating')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Follow.countDocuments({ followerId: req.params.userId }),
    ]);

    res.json({
      following: docs.map((d) => d.followingId).filter(Boolean),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    logger.error({ err: error }, 'Get following error');
    res.status(500).json({ message: 'Error fetching following' });
  }
});

// Block / Unblock / Report user
router.post('/:userId/block', authenticate, validateObjectId('userId'), async (req, res) => {
  try {
    const { userId } = req.params;
    if (userId === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot block yourself' });
    }

    const targetUser = await User.findOne({ _id: userId, isActive: true }).select('_id');
    if (!targetUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    await Block.findOneAndUpdate(
      { blockerId: req.user._id, blockedId: userId },
      { $setOnInsert: { blockerId: req.user._id, blockedId: userId } },
      { upsert: true }
    );

    // Sever follow relationships in both directions
    await Follow.deleteMany({
      $or: [
        { followerId: req.user._id, followingId: userId },
        { followerId: userId, followingId: req.user._id },
      ],
    });

    res.json({ message: 'User blocked successfully' });
  } catch (error) {
    logger.error({ err: error }, 'Block user error');
    res.status(500).json({ message: 'Error blocking user' });
  }
});

router.delete('/:userId/block', authenticate, validateObjectId('userId'), async (req, res) => {
  try {
    await Block.deleteOne({ blockerId: req.user._id, blockedId: req.params.userId });
    res.json({ message: 'User unblocked successfully' });
  } catch (error) {
    logger.error({ err: error }, 'Unblock user error');
    res.status(500).json({ message: 'Error unblocking user' });
  }
});

router.post('/:userId/report', authenticate, validateObjectId('userId'), validateReason, async (req, res) => {
  try {
    const { userId } = req.params;
    const reason = (req.body?.reason || '').trim();
    if (!reason) {
      return res.status(400).json({ message: 'Report reason is required' });
    }
    if (userId === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot report yourself' });
    }

    const targetUser = await User.findOne({ _id: userId, isActive: true }).select('_id');
    if (!targetUser) {
      return res.status(404).json({ message: 'User not found' });
    }

    const existing = await Report.findOne({
      reporterId: req.user._id,
      targetUserId: userId,
      status: 'open',
    });
    if (existing) {
      return res.status(409).json({ message: 'You already have an open report for this user' });
    }

    const report = await Report.create({
      reporterId: req.user._id,
      targetUserId: userId,
      reason,
    });

    res.status(201).json({ message: 'Report submitted successfully', reportId: report._id });
  } catch (error) {
    logger.error({ err: error }, 'Report user error');
    res.status(500).json({ message: 'Error submitting report' });
  }
});

export default router;