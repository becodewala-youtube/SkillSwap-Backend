import express from 'express';
import Skill from '../models/Skill.js';
import User from '../models/User.js';
import { authenticate } from '../middleware/auth.js';
import {
  validateCategoryParam,
  validateObjectId,
  validatePagination,
  validateSearch,
  validateSkill,
} from '../middleware/validation.js';
import { escapeRegex } from '../utils/sanitize.js';

const router = express.Router();

// Create skill
router.post('/', authenticate, validateSkill, async (req, res) => {
  try {
    const allowedFields = ['title', 'description', 'category', 'proficiency', 'tags', 'availableDays', 'availableTimeSlots'];
    const skillData = { userId: req.user._id };
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        skillData[field] = req.body[field];
      }
    }

    const skill = new Skill(skillData);
    await skill.save();

    // Add skill to user's skills array
    await User.findByIdAndUpdate(req.user._id, {
      $push: { skills: skill._id }
    });

    await skill.populate('userId', 'name avatar');

    res.status(201).json({
      message: 'Skill created successfully',
      skill
    });
  } catch (error) {
    console.error('Create skill error:', error);
    res.status(500).json({ message: 'Error creating skill' });
  }
});

// Get user's skills
router.get('/my-skills', authenticate, async (req, res) => {
  try {
    const skills = await Skill.find({ userId: req.user._id, isActive: true })
      .populate('endorsements.userId', 'name avatar')
      .sort({ createdAt: -1 });

    res.json({ skills });
  } catch (error) {
    console.error('Get user skills error:', error);
    res.status(500).json({ message: 'Error fetching skills' });
  }
});

// Search skills
router.get('/search', validateSearch, validatePagination, async (req, res) => {
  try {
    const { 
      q, 
      category, 
      proficiency, 
      location,
      page = 1, 
      limit = 12,
      sortBy = 'relevance'
    } = req.query;

    const query = { isActive: true };

    // Text search (escaped against regex injection / ReDoS)
    if (q) {
      query.title = { $regex: escapeRegex(q), $options: 'i' };
    }

    // Category filter
    if (category) {
      query.category = category;
    }

    // Proficiency filter
    if (proficiency) {
      query.proficiency = proficiency;
    }

    // Location filter (search in user's location)
    let userLocationFilter = {};
    if (location) {
      userLocationFilter.location = { $regex: escapeRegex(location), $options: 'i' };
    }

    // Sorting
    let sort = {};
    switch (sortBy) {
      case 'relevance':
       sort = { createdAt: -1 };

        break;
      case 'rating':
        sort = { 'rating.average': -1, 'rating.count': -1 };
        break;
      case 'newest':
        sort = { createdAt: -1 };
        break;
      case 'exchanges':
        sort = { exchangeCount: -1 };
        break;
      default:
        sort = { createdAt: -1 };
    }

    const skip = (page - 1) * limit;

    // Build aggregation pipeline
    const pipeline = [
      { $match: query },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user',
          pipeline: [
            { $match: { isActive: true, ...userLocationFilter } },
            { $project: { name: 1, avatar: 1, location: 1, rating: 1 } }
          ]
        }
      },
      { $match: { 'user.0': { $exists: true } } },
      { $unwind: '$user' },
      { $sort: sort },
      { $skip: skip },
      { $limit: parseInt(limit) }
    ];

    // Count pipeline
    const countPipeline = [
      { $match: query },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          as: 'user',
          pipeline: [
            { $match: { isActive: true, ...userLocationFilter } }
          ]
        }
      },
      { $match: { 'user.0': { $exists: true } } },
      { $count: 'total' }
    ];

    const [skills, countResult] = await Promise.all([
      Skill.aggregate(pipeline),
      Skill.aggregate(countPipeline)
    ]);

    const total = countResult[0]?.total || 0;

    res.json({
      skills,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Search skills error:', error);
    res.status(500).json({ message: 'Error searching skills' });
  }
});

// Get skill by ID
router.get('/:skillId', validateObjectId('skillId'), async (req, res) => {
  try {
    const { skillId } = req.params;

    const skill = await Skill.findById(skillId)
      .populate('userId', 'name avatar location rating')
      .populate('endorsements.userId', 'name avatar');

    if (!skill || !skill.isActive) {
      return res.status(404).json({ message: 'Skill not found' });
    }

    res.json({ skill });
  } catch (error) {
    console.error('Get skill error:', error);
    res.status(500).json({ message: 'Error fetching skill' });
  }
});

// Update skill
router.put('/:skillId', authenticate, validateObjectId('skillId'), validateSkill, async (req, res) => {
  try {
    const { skillId } = req.params;

    const skill = await Skill.findOne({ 
      _id: skillId, 
      userId: req.user._id 
    });

    if (!skill) {
      return res.status(404).json({ message: 'Skill not found or not authorized' });
    }

    // Update allowed fields
    const allowedUpdates = ['title', 'description', 'category', 'proficiency', 'tags', 'availableDays', 'availableTimeSlots'];
    
    allowedUpdates.forEach(field => {
      if (req.body[field] !== undefined) {
        skill[field] = req.body[field];
      }
    });

    await skill.save();
    await skill.populate('userId', 'name avatar');
    await skill.populate('endorsements.userId', 'name avatar');

    res.json({
      message: 'Skill updated successfully',
      skill
    });
  } catch (error) {
    console.error('Update skill error:', error);
    res.status(500).json({ message: 'Error updating skill' });
  }
});

// Delete skill
router.delete('/:skillId', authenticate, validateObjectId('skillId'), async (req, res) => {
  try {
    const { skillId } = req.params;

    const skill = await Skill.findOne({ 
      _id: skillId, 
      userId: req.user._id 
    });

    if (!skill) {
      return res.status(404).json({ message: 'Skill not found or not authorized' });
    }

    // Soft delete
    skill.isActive = false;
    await skill.save();

    // Remove from user's skills array
    await User.findByIdAndUpdate(req.user._id, {
      $pull: { skills: skillId }
    });

    res.json({ message: 'Skill deleted successfully' });
  } catch (error) {
    console.error('Delete skill error:', error);
    res.status(500).json({ message: 'Error deleting skill' });
  }
});

// Get skills by category
router.get('/category/:category', validateCategoryParam, validatePagination, async (req, res) => {
  try {
    const { category } = req.params;
    const page = req.query.page || 1;
    const limit = req.query.limit || 12;

    const query = { category, isActive: true };
    const skip = (page - 1) * limit;

    const [skills, total] = await Promise.all([
      Skill.find(query)
        .populate('userId', 'name avatar location rating')
        .sort({ 'rating.average': -1, exchangeCount: -1 })
        .skip(skip)
        .limit(limit),
      Skill.countDocuments(query)
    ]);

    res.json({
      skills,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get skills by category error:', error);
    res.status(500).json({ message: 'Error fetching skills' });
  }
});

// Get popular skills
router.get('/popular/trending', validatePagination, async (req, res) => {
  try {
    const limit = req.query.limit || 10;

    const skills = await Skill.find({ isActive: true })
      .populate('userId', 'name avatar rating')
      .sort({ exchangeCount: -1, 'rating.average': -1 })
      .limit(limit);

    res.json({ skills });
  } catch (error) {
    console.error('Get popular skills error:', error);
    res.status(500).json({ message: 'Error fetching popular skills' });
  }
});

export default router;