import express from 'express';
import User from '../models/User.js';
import Skill from '../models/Skill.js';
import Review from '../models/Review.js';
import { authenticate } from '../middleware/auth.js';
import { validateUpdateProfile, validatePagination } from '../middleware/validation.js';

const router = express.Router();

// Get user profile
router.get('/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findById(userId)
      .populate('skills')
      .select('-password -refreshToken -verificationToken -resetPasswordToken');

    if (!user || !user.isActive) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Get user's reviews
    const reviews = await Review.find({ 
      reviewedUserId: userId,
      isPublic: true 
    })
    .populate('reviewerId', 'name avatar')
    .populate('skillId', 'title')
    .sort({ createdAt: -1 })
    .limit(10);

    res.json({
      user: user.getPublicProfile(),
      reviews
    });
  } catch (error) {
    console.error('Get user profile error:', error);
    res.status(500).json({ message: 'Error fetching user profile' });
  }
});

// Update user profile
router.put('/profile', authenticate, validateUpdateProfile, async (req, res) => {
  try {
    const allowedUpdates = ['name', 'bio', 'location', 'availability', 'preferences'];
    const updates = {};

    // Filter allowed updates
    Object.keys(req.body).forEach(key => {
      if (allowedUpdates.includes(key)) {
        updates[key] = req.body[key];
      }
    });

    const user = await User.findByIdAndUpdate(
      req.user._id,
      updates,
      { new: true, runValidators: true }
    ).select('-password -refreshToken');

    res.json({
      message: 'Profile updated successfully',
      user: user.getPublicProfile()
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ message: 'Error updating profile' });
  }
});

// Search users
router.get('/', validatePagination, async (req, res) => {
  try {
    const { 
      q, 
      location, 
      skills, 
      page = 1, 
      limit = 12,
      sortBy = 'rating'
    } = req.query;

    const query = { isActive: true };

    // Text search
    if (q) {
      query.$or = [
        { name: { $regex: q, $options: 'i' } },
        { bio: { $regex: q, $options: 'i' } }
      ];
    }

    // Location filter
    if (location) {
      query.location = { $regex: location, $options: 'i' };
    }

    // Skills filter
    if (skills) {
      const skillIds = skills.split(',');
      query.skills = { $in: skillIds };
    }

    // Sorting
    let sort = {};
    switch (sortBy) {
      case 'rating':
        sort = { 'rating.average': -1, 'rating.count': -1 };
        break;
      case 'newest':
        sort = { createdAt: -1 };
        break;
      case 'name':
        sort = { name: 1 };
        break;
      default:
        sort = { 'rating.average': -1 };
    }

    const skip = (page - 1) * limit;

    const [users, total] = await Promise.all([
      User.find(query)
        .populate('skills', 'title category proficiency')
        .select('-password -refreshToken -verificationToken -resetPasswordToken')
        .sort(sort)
        .skip(skip)
        .limit(parseInt(limit)),
      User.countDocuments(query)
    ]);

    res.json({
      users: users.map(user => user.getPublicProfile()),
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Search users error:', error);
    res.status(500).json({ message: 'Error searching users' });
  }
});

// Get user's dashboard data
router.get('/dashboard/stats', authenticate, async (req, res) => {
  try {
    const userId = req.user._id;

    // Get user's skills count
    const skillsCount = await Skill.countDocuments({ userId });

    // Get exchange requests stats
    const SkillExchangeRequest = (await import('../models/SkillExchangeRequest.js')).default;
    const [sentRequests, receivedRequests, completedExchanges] = await Promise.all([
      SkillExchangeRequest.countDocuments({ senderId: userId }),
      SkillExchangeRequest.countDocuments({ receiverId: userId }),
      SkillExchangeRequest.countDocuments({ 
        $or: [{ senderId: userId }, { receiverId: userId }],
        status: 'completed'
      })
    ]);

    // Get recent reviews
    const recentReviews = await Review.find({ reviewedUserId: userId })
      .populate('reviewerId', 'name avatar')
      .sort({ createdAt: -1 })
      .limit(5);

    // Get pending notifications count
    const Notification = (await import('../models/Notification.js')).default;
    const unreadNotifications = await Notification.countDocuments({
      userId,
      isRead: false
    });

    res.json({
      stats: {
        skillsCount,
        sentRequests,
        receivedRequests,
        completedExchanges,
        unreadNotifications,
        rating: req.user.rating
      },
      recentReviews
    });
  } catch (error) {
    console.error('Get dashboard stats error:', error);
    res.status(500).json({ message: 'Error fetching dashboard data' });
  }
});

// Endorse a user's skill
router.post('/:userId/skills/:skillId/endorse', authenticate, async (req, res) => {
  try {
    const { userId, skillId } = req.params;
    const { message } = req.body;

    if (userId === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot endorse your own skill' });
    }

    const skill = await Skill.findOne({ _id: skillId, userId });
    if (!skill) {
      return res.status(404).json({ message: 'Skill not found' });
    }

    // Check if already endorsed
    const existingEndorsement = skill.endorsements.find(
      endorsement => endorsement.userId.toString() === req.user._id.toString()
    );

    if (existingEndorsement) {
      return res.status(400).json({ message: 'You have already endorsed this skill' });
    }

    // Add endorsement
    skill.endorsements.push({
      userId: req.user._id,
      message: message || '',
      createdAt: new Date()
    });

    await skill.save();

    // Create notification
    const Notification = (await import('../models/Notification.js')).default;
    await Notification.create({
      userId,
      type: 'skill_endorsed',
      title: 'Skill Endorsed',
      message: `${req.user.name} endorsed your ${skill.title} skill`,
      data: { skillId, userId: req.user._id }
    });

    res.json({ message: 'Skill endorsed successfully' });
  } catch (error) {
    console.error('Endorse skill error:', error);
    res.status(500).json({ message: 'Error endorsing skill' });
  }
});


// Follow user
router.post('/:userId/follow', authenticate, async (req, res) => {
  try {
    const { userId } = req.params;
    
    if (userId === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot follow yourself' });
    }

    const userToFollow = await User.findById(userId);
    if (!userToFollow) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Add to followers/following (you can implement this based on your needs)
    res.json({ message: 'User followed successfully' });
  } catch (error) {
    console.error('Follow user error:', error);
    res.status(500).json({ message: 'Error following user' });
  }
});

// Unfollow user
router.delete('/:userId/follow', authenticate, async (req, res) => {
  try {
    const { userId } = req.params;
    
    // Remove from followers/following
    res.json({ message: 'User unfollowed successfully' });
  } catch (error) {
    console.error('Unfollow user error:', error);
    res.status(500).json({ message: 'Error unfollowing user' });
  }
});



export default router;