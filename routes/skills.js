import express from 'express';
import Skill from '../models/Skill.js';
import User from '../models/User.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Notification from '../models/Notification.js';
import { authenticate } from '../middleware/auth.js';
import {
  validateCategoryParam,
  validateObjectId,
  validatePagination,
  validateSearch,
  validateSkill,
  validateSkillPatch,
} from '../middleware/validation.js';
import { escapeRegex } from '../utils/sanitize.js';
import { logger } from '../utils/logger.js';
import { getIO } from '../socket/io.js';

const router = express.Router();

const WRITABLE_SKILL_FIELDS = [
  'title',
  'description',
  'category',
  'proficiency',
  'tags',
  'availableDays',
  'availableTimeSlots',
];

const pickWritableFields = (body) => {
  const picked = {};
  for (const field of WRITABLE_SKILL_FIELDS) {
    if (body[field] !== undefined) {
      picked[field] = body[field];
    }
  }
  return picked;
};

// Create skill
router.post('/', authenticate, validateSkill, async (req, res) => {
  try {
    const skill = new Skill({
      ...pickWritableFields(req.body),
      userId: req.user._id,
    });
    await skill.save();

    await User.findByIdAndUpdate(req.user._id, {
      $push: { skills: skill._id },
    });

    await skill.populate('userId', 'name avatar');

    res.status(201).json({
      message: 'Skill created successfully',
      skill,
    });
  } catch (error) {
    logger.error({ err: error }, 'Create skill error');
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
    logger.error({ err: error }, 'Get user skills error');
    res.status(500).json({ message: 'Error fetching skills' });
  }
});

// Autocomplete skill titles/tags
router.get('/autocomplete', validateSearch, async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) {
      return res.json({ suggestions: [] });
    }

    const regex = { $regex: `^${escapeRegex(q)}`, $options: 'i' };
    const skills = await Skill.find({
      isActive: true,
      $or: [{ title: regex }, { tags: regex }],
    })
      .select('title category tags')
      .sort({ exchangeCount: -1, 'rating.average': -1 })
      .limit(10)
      .lean();

    const suggestions = [];
    const seen = new Set();
    for (const s of skills) {
      const key = s.title.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        suggestions.push({ title: s.title, category: s.category });
      }
    }

    res.json({ suggestions });
  } catch (error) {
    logger.error({ err: error }, 'Skill autocomplete error');
    res.status(500).json({ message: 'Error fetching suggestions' });
  }
});

// Search skills (uses text index for relevance, filters active owners, consistent userId shape)
router.get('/search', validateSearch, validatePagination, async (req, res) => {
  try {
    const {
      q,
      category,
      proficiency,
      location,
      sortBy = 'relevance',
    } = req.query;
    const page = req.query.page || 1;
    const limit = req.query.limit || 12;
    const skip = (page - 1) * limit;

    const matchStage = { isActive: true };
    if (category) matchStage.category = category;
    if (proficiency) matchStage.proficiency = proficiency;

    const useTextSearch = Boolean(q && q.trim().length >= 3);
    if (useTextSearch) {
      matchStage.$text = { $search: q.trim() };
    } else if (q) {
      const safe = escapeRegex(q.trim());
      matchStage.$or = [
        { title: { $regex: safe, $options: 'i' } },
        { tags: { $regex: safe, $options: 'i' } },
      ];
    }

    const userMatch = { isActive: true };
    if (location) {
      userMatch.location = { $regex: escapeRegex(location.trim()), $options: 'i' };
    }

    let sortStage;
    switch (sortBy) {
      case 'relevance':
        sortStage = useTextSearch
          ? { score: { $meta: 'textScore' }, createdAt: -1 }
          : { createdAt: -1 };
        break;
      case 'rating':
        sortStage = { 'rating.average': -1, 'rating.count': -1 };
        break;
      case 'exchanges':
        sortStage = { exchangeCount: -1 };
        break;
      case 'newest':
      default:
        sortStage = { createdAt: -1 };
        break;
    }

    const pipeline = [{ $match: matchStage }];
    if (useTextSearch && sortBy === 'relevance') {
      pipeline.push({ $addFields: { score: { $meta: 'textScore' } } });
    }

    if (!location) {
      // Fast path: sort/paginate before joining users
      pipeline.push(
        { $sort: sortStage },
        {
          $lookup: {
            from: 'users',
            localField: 'userId',
            foreignField: '_id',
            pipeline: [
              { $match: userMatch },
              { $project: { name: 1, avatar: 1, location: 1, rating: 1 } },
            ],
            as: 'ownerArr',
          },
        },
        { $match: { 'ownerArr.0': { $exists: true } } },
        { $skip: skip },
        { $limit: limit },
        { $addFields: { userId: { $arrayElemAt: ['$ownerArr', 0] } } },
        { $project: { ownerArr: 0, score: 0 } }
      );
    } else {
      pipeline.push(
        {
          $lookup: {
            from: 'users',
            localField: 'userId',
            foreignField: '_id',
            pipeline: [
              { $match: userMatch },
              { $project: { name: 1, avatar: 1, location: 1, rating: 1 } },
            ],
            as: 'ownerArr',
          },
        },
        { $match: { 'ownerArr.0': { $exists: true } } },
        { $sort: sortStage },
        { $skip: skip },
        { $limit: limit },
        { $addFields: { userId: { $arrayElemAt: ['$ownerArr', 0] } } },
        { $project: { ownerArr: 0, score: 0 } }
      );
    }

    const countPipeline = [
      { $match: matchStage },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          pipeline: [{ $match: userMatch }, { $project: { _id: 1 } }],
          as: 'ownerArr',
        },
      },
      { $match: { 'ownerArr.0': { $exists: true } } },
      { $count: 'total' },
    ];

    const [skills, countResult] = await Promise.all([
      Skill.aggregate(pipeline),
      Skill.aggregate(countPipeline),
    ]);

    const total = countResult[0]?.total || 0;
    res.json({
      skills,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    logger.error({ err: error }, 'Search skills error');
    res.status(500).json({ message: 'Error searching skills' });
  }
});

// Get skills by category (excludes inactive owners)
router.get('/category/:category', validateCategoryParam, validatePagination, async (req, res) => {
  try {
    const { category } = req.params;
    const page = req.query.page || 1;
    const limit = req.query.limit || 12;
    const skip = (page - 1) * limit;

    const basePipeline = [
      { $match: { category, isActive: true } },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          pipeline: [
            { $match: { isActive: true } },
            { $project: { name: 1, avatar: 1, location: 1, rating: 1 } },
          ],
          as: 'ownerArr',
        },
      },
      { $match: { 'ownerArr.0': { $exists: true } } },
    ];

    const [skills, countResult] = await Promise.all([
      Skill.aggregate([
        ...basePipeline,
        { $sort: { 'rating.average': -1, exchangeCount: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $addFields: { userId: { $arrayElemAt: ['$ownerArr', 0] } } },
        { $project: { ownerArr: 0 } },
      ]),
      Skill.aggregate([...basePipeline, { $count: 'total' }]),
    ]);

    const total = countResult[0]?.total || 0;
    res.json({
      skills,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    logger.error({ err: error }, 'Get skills by category error');
    res.status(500).json({ message: 'Error fetching skills' });
  }
});

// Get popular skills (excludes inactive owners)
router.get('/popular/trending', validatePagination, async (req, res) => {
  try {
    const limit = req.query.limit || 10;

    const skills = await Skill.aggregate([
      { $match: { isActive: true } },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          pipeline: [
            { $match: { isActive: true } },
            { $project: { name: 1, avatar: 1, rating: 1 } },
          ],
          as: 'ownerArr',
        },
      },
      { $match: { 'ownerArr.0': { $exists: true } } },
      { $sort: { exchangeCount: -1, 'rating.average': -1 } },
      { $limit: limit },
      { $addFields: { userId: { $arrayElemAt: ['$ownerArr', 0] } } },
      { $project: { ownerArr: 0 } },
    ]);

    res.json({ skills });
  } catch (error) {
    logger.error({ err: error }, 'Get popular skills error');
    res.status(500).json({ message: 'Error fetching popular skills' });
  }
});

// Get skill by ID (excludes inactive owners)
router.get('/:skillId', validateObjectId('skillId'), async (req, res) => {
  try {
    const skill = await Skill.findById(req.params.skillId)
      .populate('userId', 'name avatar location rating isActive')
      .populate('endorsements.userId', 'name avatar');

    if (!skill || !skill.isActive || !skill.userId || !skill.userId.isActive) {
      return res.status(404).json({ message: 'Skill not found' });
    }

    const skillObj = skill.toObject();
    delete skillObj.userId.isActive;
    res.json({ skill: skillObj });
  } catch (error) {
    logger.error({ err: error }, 'Get skill error');
    res.status(500).json({ message: 'Error fetching skill' });
  }
});

// Full update skill
router.put('/:skillId', authenticate, validateObjectId('skillId'), validateSkill, async (req, res) => {
  try {
    const skill = await Skill.findOne({ _id: req.params.skillId, userId: req.user._id, isActive: true });
    if (!skill) {
      return res.status(404).json({ message: 'Skill not found or not authorized' });
    }

    Object.assign(skill, pickWritableFields(req.body));
    await skill.save();
    await skill.populate('userId', 'name avatar');
    await skill.populate('endorsements.userId', 'name avatar');

    res.json({ message: 'Skill updated successfully', skill });
  } catch (error) {
    logger.error({ err: error }, 'Update skill error');
    res.status(500).json({ message: 'Error updating skill' });
  }
});

// Partial update skill
router.patch('/:skillId', authenticate, validateObjectId('skillId'), validateSkillPatch, async (req, res) => {
  try {
    const skill = await Skill.findOne({ _id: req.params.skillId, userId: req.user._id, isActive: true });
    if (!skill) {
      return res.status(404).json({ message: 'Skill not found or not authorized' });
    }

    Object.assign(skill, pickWritableFields(req.body));
    await skill.save();
    await skill.populate('userId', 'name avatar');
    await skill.populate('endorsements.userId', 'name avatar');

    res.json({ message: 'Skill updated successfully', skill });
  } catch (error) {
    logger.error({ err: error }, 'Patch skill error');
    res.status(500).json({ message: 'Error updating skill' });
  }
});

// Soft delete skill and cancel/notify pending requests referencing it
router.delete('/:skillId', authenticate, validateObjectId('skillId'), async (req, res) => {
  try {
    const { skillId } = req.params;
    const skill = await Skill.findOne({ _id: skillId, userId: req.user._id, isActive: true });
    if (!skill) {
      return res.status(404).json({ message: 'Skill not found or not authorized' });
    }

    skill.isActive = false;
    await skill.save();

    await User.findByIdAndUpdate(req.user._id, {
      $pull: { skills: skillId },
    });

    const pendingRequests = await SkillExchangeRequest.find({
      status: 'pending',
      $or: [{ senderSkillId: skillId }, { receiverSkillId: skillId }],
    });

    if (pendingRequests.length > 0) {
      const requestIds = pendingRequests.map((r) => r._id);
      await SkillExchangeRequest.updateMany(
        { _id: { $in: requestIds }, status: 'pending' },
        {
          $set: {
            status: 'cancelled',
            cancelledBy: req.user._id,
            cancellationReason: 'Referenced skill was removed',
          },
        }
      );

      const notifications = pendingRequests.map((r) => {
        const counterpartyId =
          r.senderId.toString() === req.user._id.toString() ? r.receiverId : r.senderId;
        return {
          userId: counterpartyId,
          type: 'request_cancelled',
          title: 'Request Cancelled',
          message: `A pending request for "${skill.title}" was cancelled because the skill was deleted.`,
          data: { requestId: r._id, skillId: skill._id, userId: req.user._id },
        };
      });

      const created = await Notification.insertMany(notifications);
      const io = getIO();
      for (const n of created) {
        io?.to(`user_${n.userId}`).emit('notification', { type: 'request_cancelled', notification: n });
      }
    }

    res.json({ message: 'Skill deleted successfully' });
  } catch (error) {
    logger.error({ err: error }, 'Delete skill error');
    res.status(500).json({ message: 'Error deleting skill' });
  }
});

export default router;