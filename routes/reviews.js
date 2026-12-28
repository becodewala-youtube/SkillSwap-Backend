import express from 'express';
import Review from '../models/Review.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import User from '../models/User.js';
import Skill from '../models/Skill.js';
import Notification from '../models/Notification.js';
import { authenticate } from '../middleware/auth.js';
import {
  validateCreateReview,
  validateObjectId,
  validatePagination,
  validateReason,
  validateReview,
} from '../middleware/validation.js';
import {
  recomputeUserAndSkillRatings,
  runWithOptionalTransaction,
} from '../utils/ratings.js';
import { getIO } from '../socket/io.js';

const router = express.Router();

// Create review
router.post('/', authenticate, validateCreateReview, async (req, res) => {
  try {
    const { requestId, rating, review, categories } = req.body;

    const exchangeRequest = await SkillExchangeRequest.findById(requestId);
    if (!exchangeRequest) {
      return res.status(404).json({ message: 'Exchange request not found' });
    }

    if (exchangeRequest.status !== 'completed') {
      return res.status(400).json({ message: 'Can only review completed exchanges' });
    }

    const isSender = exchangeRequest.senderId.toString() === req.user._id.toString();
    const isReceiver = exchangeRequest.receiverId.toString() === req.user._id.toString();
    if (!isSender && !isReceiver) {
      return res.status(403).json({ message: 'Not authorized to review this exchange' });
    }

    const reviewedUserId = isSender ? exchangeRequest.receiverId : exchangeRequest.senderId;
    const skillId = isSender ? exchangeRequest.receiverSkillId : exchangeRequest.senderSkillId;

    const reviewedUser = await User.findById(reviewedUserId);
    if (!reviewedUser) {
      return res.status(404).json({ message: 'Reviewed user no longer exists' });
    }

    const existingReview = await Review.findOne({ reviewerId: req.user._id, requestId });
    if (existingReview) {
      return res.status(409).json({ message: 'You have already reviewed this exchange' });
    }

    const newReview = await runWithOptionalTransaction(async (session) => {
      const doc = new Review({
        reviewerId: req.user._id,
        reviewedUserId,
        requestId,
        skillId,
        rating,
        review,
        categories,
      });
      await doc.save(session ? { session } : {});
      await recomputeUserAndSkillRatings(reviewedUserId, skillId, session);
      return doc;
    });

    await newReview.populate([
      { path: 'reviewerId', select: 'name avatar' },
      { path: 'skillId', select: 'title category' },
    ]);

    const notification = await Notification.create({
      userId: reviewedUserId,
      type: 'review_received',
      title: 'New Review Received',
      message: `${req.user.name} left you a ${rating}-star review`,
      data: { reviewId: newReview._id, userId: req.user._id },
    });

    getIO()?.to(`user_${reviewedUserId}`).emit('notification', {
      type: 'review_received',
      notification,
      review: newReview,
    });

    res.status(201).json({
      message: 'Review created successfully',
      review: newReview,
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: 'You have already reviewed this exchange' });
    }
    console.error('Create review error:', error);
    res.status(500).json({ message: 'Error creating review' });
  }
});

// Get reviews for a user
router.get('/user/:userId', validateObjectId('userId'), validatePagination, async (req, res) => {
  try {
    const { userId } = req.params;
    const page = req.query.page || 1;
    const limit = req.query.limit || 10;
    const skip = (page - 1) * limit;

    const user = await User.findOne({ _id: userId, isActive: true }).select('_id');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const [reviews, total] = await Promise.all([
      Review.find({ reviewedUserId: userId, isPublic: true })
        .populate('reviewerId', 'name avatar')
        .populate('skillId', 'title category')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Review.countDocuments({ reviewedUserId: userId, isPublic: true }),
    ]);

    res.json({
      reviews,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('Get user reviews error:', error);
    res.status(500).json({ message: 'Error fetching reviews' });
  }
});

// Get reviews by current user
router.get('/my-reviews', authenticate, validatePagination, async (req, res) => {
  try {
    const page = req.query.page || 1;
    const limit = req.query.limit || 10;
    const skip = (page - 1) * limit;

    const [reviews, total] = await Promise.all([
      Review.find({ reviewerId: req.user._id })
        .populate('reviewedUserId', 'name avatar')
        .populate('skillId', 'title category')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Review.countDocuments({ reviewerId: req.user._id }),
    ]);

    res.json({
      reviews,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('Get my reviews error:', error);
    res.status(500).json({ message: 'Error fetching your reviews' });
  }
});

// Get review by ID
router.get('/:reviewId', validateObjectId('reviewId'), async (req, res) => {
  try {
    const review = await Review.findById(req.params.reviewId)
      .populate('reviewerId', 'name avatar')
      .populate('reviewedUserId', 'name avatar')
      .populate('skillId', 'title category');

    if (!review || !review.isPublic) {
      return res.status(404).json({ message: 'Review not found' });
    }

    res.json({ review });
  } catch (error) {
    console.error('Get review error:', error);
    res.status(500).json({ message: 'Error fetching review' });
  }
});

// Update review (transactional + exact aggregation recomputation)
router.put('/:reviewId', authenticate, validateObjectId('reviewId'), validateReview, async (req, res) => {
  try {
    const { reviewId } = req.params;
    const { rating, review, categories } = req.body;

    const updated = await runWithOptionalTransaction(async (session) => {
      const findQuery = Review.findOne({ _id: reviewId, reviewerId: req.user._id });
      if (session) findQuery.session(session);
      const existingReview = await findQuery;
      if (!existingReview) return null;

      existingReview.rating = rating;
      if (review !== undefined) existingReview.review = review;
      if (categories !== undefined) existingReview.categories = categories;
      await existingReview.save(session ? { session } : {});

      await recomputeUserAndSkillRatings(
        existingReview.reviewedUserId,
        existingReview.skillId,
        session
      );
      return existingReview;
    });

    if (!updated) {
      return res.status(404).json({ message: 'Review not found or not authorized' });
    }

    await updated.populate([
      { path: 'reviewerId', select: 'name avatar' },
      { path: 'skillId', select: 'title category' },
    ]);

    res.json({ message: 'Review updated successfully', review: updated });
  } catch (error) {
    console.error('Update review error:', error);
    res.status(500).json({ message: 'Error updating review' });
  }
});

// Delete review (transactional + exact aggregation recomputation)
router.delete('/:reviewId', authenticate, validateObjectId('reviewId'), async (req, res) => {
  try {
    const { reviewId } = req.params;

    const deleted = await runWithOptionalTransaction(async (session) => {
      const opts = session ? { session } : {};
      const review = await Review.findOneAndDelete(
        { _id: reviewId, reviewerId: req.user._id },
        opts
      );
      if (!review) return null;

      await recomputeUserAndSkillRatings(review.reviewedUserId, review.skillId, session);
      return review;
    });

    if (!deleted) {
      return res.status(404).json({ message: 'Review not found or not authorized' });
    }

    res.json({ message: 'Review deleted successfully' });
  } catch (error) {
    console.error('Delete review error:', error);
    res.status(500).json({ message: 'Error deleting review' });
  }
});

// Report review
router.post('/:reviewId/report', authenticate, validateObjectId('reviewId'), validateReason, async (req, res) => {
  try {
    const { reviewId } = req.params;
    const { reason = '' } = req.body;

    const review = await Review.findOne({ _id: reviewId, isPublic: true });
    if (!review) {
      return res.status(404).json({ message: 'Review not found' });
    }

    const updated = await Review.findOneAndUpdate(
      { _id: reviewId, isPublic: true, 'reportedBy.userId': { $ne: req.user._id } },
      {
        $push: { reportedBy: { userId: req.user._id, reason, reportedAt: new Date() } },
        $set: { isReported: true },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      return res.status(409).json({ message: 'You have already reported this review' });
    }

    res.json({ message: 'Review reported successfully' });
  } catch (error) {
    console.error('Report review error:', error);
    res.status(500).json({ message: 'Error reporting review' });
  }
});

// Get reviews for a skill
router.get('/skill/:skillId', validateObjectId('skillId'), validatePagination, async (req, res) => {
  try {
    const { skillId } = req.params;
    const page = req.query.page || 1;
    const limit = req.query.limit || 10;
    const skip = (page - 1) * limit;

    const skill = await Skill.findOne({ _id: skillId, isActive: true }).select('_id');
    if (!skill) {
      return res.status(404).json({ message: 'Skill not found' });
    }

    const [reviews, total] = await Promise.all([
      Review.find({ skillId, isPublic: true })
        .populate('reviewerId', 'name avatar')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Review.countDocuments({ skillId, isPublic: true }),
    ]);

    res.json({
      reviews,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    console.error('Get skill reviews error:', error);
    res.status(500).json({ message: 'Error fetching skill reviews' });
  }
});

export default router;