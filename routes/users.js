import express from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Skill from '../models/Skill.js';
import Review from '../models/Review.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Notification from '../models/Notification.js';
import { authenticate } from '../middleware/auth.js';
import {
  validateEndorsement,
  validateObjectId,
  validatePagination,
  validateUpdateProfile,
} from '../middleware/validation.js';
import { escapeRegex } from '../utils/sanitize.js';
import { getIO } from '../socket/io.js';

const router = express.Router();

// Get user profile
router.get('/:userId', validateObjectId('userId'), async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findById(userId).populate('skills');
    if (!user || !user.isActive) {
      return res.status(404).json({ message: 'User not found' });
    }

    const reviews = await Review.find({ reviewedUserId: userId, isPublic: true })
      .populate('reviewerId', 'name avatar')
      .populate('skillId', 'title')
      .sort({ createdAt: -1 })
      .limit(10);

    res.json({
      user: user.getPublicProfile(),
      reviews,
    });
  } catch (error) {
    console.error('Get user profile error:', error);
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
    console.error('Update profile error:', error);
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
        .populate('skills', 'title category proficiency')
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
    console.error('Search users error:', error);
    res.status(500).json({ message: 'Error searching users' });
  }
});

// Get user's dashboard data (static imports, active skills only)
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
    ]);

    res.json({
      stats: {
        skillsCount,
        sentRequests,
        receivedRequests,
        completedExchanges,
        unreadNotifications,
        rating: req.user.rating,
      },
      recentReviews,
    });
  } catch (error) {
    console.error('Get dashboard stats error:', error);
    res.status(500).json({ message: 'Error fetching dashboard data' });
  }
});

// Endorse a user's skill (requires completed exchange + atomic duplicate prevention)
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
      console.error('Endorse skill error:', error);
      res.status(500).json({ message: 'Error endorsing skill' });
    }
  }
);

// Follow user (placeholder wired to real Follow model in Phase 3)
router.post('/:userId/follow', authenticate, validateObjectId('userId'), async (req, res) => {
  try {
    const { userId } = req.params;
    if (userId === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot follow yourself' });
    }

    const userToFollow = await User.findOne({ _id: userId, isActive: true });
    if (!userToFollow) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.json({ message: 'User followed successfully' });
  } catch (error) {
    console.error('Follow user error:', error);
    res.status(500).json({ message: 'Error following user' });
  }
});

// Unfollow user (placeholder wired to real Follow model in Phase 3)
router.delete('/:userId/follow', authenticate, validateObjectId('userId'), async (req, res) => {
  try {
    res.json({ message: 'User unfollowed successfully' });
  } catch (error) {
    console.error('Unfollow user error:', error);
    res.status(500).json({ message: 'Error unfollowing user' });
  }
});

export default router;