import express from 'express';
import Review from '../models/Review.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import User from '../models/User.js';
import Skill from '../models/Skill.js';
import Notification from '../models/Notification.js';
import { authenticate } from '../middleware/auth.js';
import { validateReview, validatePagination } from '../middleware/validation.js';
import { getIO } from '../socket/io.js';

const router = express.Router();

// Create review
router.post('/', authenticate, validateReview, async (req, res) => {
  try {
    const { requestId, rating, review, categories } = req.body;

    // Validate request exists and is completed
    const exchangeRequest = await SkillExchangeRequest.findById(requestId);
    if (!exchangeRequest) {
      return res.status(404).json({ message: 'Exchange request not found' });
    }

    if (exchangeRequest.status !== 'completed') {
      return res.status(400).json({ message: 'Can only review completed exchanges' });
    }

    // Check if user is part of the exchange
    const isAuthorized = exchangeRequest.senderId.toString() === req.user._id.toString() ||
                        exchangeRequest.receiverId.toString() === req.user._id.toString();

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to review this exchange' });
    }

    // Determine who is being reviewed
    const reviewedUserId = exchangeRequest.senderId.toString() === req.user._id.toString()
      ? exchangeRequest.receiverId
      : exchangeRequest.senderId;

    const skillId = exchangeRequest.senderId.toString() === req.user._id.toString()
      ? exchangeRequest.receiverSkillId
      : exchangeRequest.senderSkillId;

    // Check if review already exists
    const existingReview = await Review.findOne({
      reviewerId: req.user._id,
      requestId
    });

    if (existingReview) {
      return res.status(400).json({ message: 'You have already reviewed this exchange' });
    }

    // Create review
    const newReview = new Review({
      reviewerId: req.user._id,
      reviewedUserId,
      requestId,
      skillId,
      rating,
      review,
      categories
    });

    await newReview.save();

    // Update user's rating
    const reviewedUser = await User.findById(reviewedUserId);
    reviewedUser.updateRating(rating);
    await reviewedUser.save();

    // Update skill's rating
    const skill = await Skill.findById(skillId);
    if (skill) {
      skill.updateRating(rating);
      await skill.save();
    }

    // Populate review data
    await newReview.populate([
      { path: 'reviewerId', select: 'name avatar' },
      { path: 'skillId', select: 'title category' }
    ]);

    // Create notification
    const notification = await Notification.create({
      userId: reviewedUserId,
      type: 'review_received',
      title: 'New Review Received',
      message: `${req.user.name} left you a ${rating}-star review`,
      data: { reviewId: newReview._id, userId: req.user._id }
    });

    // Send real-time notification
    getIO()?.to(`user_${reviewedUserId}`).emit('notification', {
      type: 'review_received',
      notification,
      review: newReview
    });

    res.status(201).json({
      message: 'Review created successfully',
      review: newReview
    });
  } catch (error) {
    console.error('Create review error:', error);
    res.status(500).json({ message: 'Error creating review' });
  }
});

// Get reviews for a user
router.get('/user/:userId', validatePagination, async (req, res) => {
  try {
    const { userId } = req.params;
    const { page = 1, limit = 10 } = req.query;

    const skip = (page - 1) * limit;

    const [reviews, total] = await Promise.all([
      Review.find({ 
        reviewedUserId: userId,
        isPublic: true
      })
        .populate('reviewerId', 'name avatar')
        .populate('skillId', 'title category')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      Review.countDocuments({ 
        reviewedUserId: userId,
        isPublic: true
      })
    ]);

    res.json({
      reviews,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get user reviews error:', error);
    res.status(500).json({ message: 'Error fetching reviews' });
  }
});

// Get reviews by current user
router.get('/my-reviews', authenticate, validatePagination, async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const skip = (page - 1) * limit;

    const [reviews, total] = await Promise.all([
      Review.find({ reviewerId: req.user._id })
        .populate('reviewedUserId', 'name avatar')
        .populate('skillId', 'title category')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      Review.countDocuments({ reviewerId: req.user._id })
    ]);

    res.json({
      reviews,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get my reviews error:', error);
    res.status(500).json({ message: 'Error fetching your reviews' });
  }
});

// Get review by ID
router.get('/:reviewId', async (req, res) => {
  try {
    const { reviewId } = req.params;

    const review = await Review.findById(reviewId)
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

// Update review
router.put('/:reviewId', authenticate, validateReview, async (req, res) => {
  try {
    const { reviewId } = req.params;
    const { rating, review, categories } = req.body;

    const existingReview = await Review.findOne({
      _id: reviewId,
      reviewerId: req.user._id
    });

    if (!existingReview) {
      return res.status(404).json({ message: 'Review not found or not authorized' });
    }

    // Store old rating for user rating update
    const oldRating = existingReview.rating;

    // Update review
    existingReview.rating = rating;
    existingReview.review = review;
    if (categories) existingReview.categories = categories;
    await existingReview.save();

    // Update user's rating
    const reviewedUser = await User.findById(existingReview.reviewedUserId);
    if (reviewedUser) {
      // Recalculate rating: remove old rating and add new rating
      const currentTotal = reviewedUser.rating.average * reviewedUser.rating.count;
      const newTotal = currentTotal - oldRating + rating;
      reviewedUser.rating.average = newTotal / reviewedUser.rating.count;
      await reviewedUser.save();
    }

    // Update skill's rating
    const skill = await Skill.findById(existingReview.skillId);
    if (skill) {
      // Recalculate skill rating
      const currentTotal = skill.rating.average * skill.rating.count;
      const newTotal = currentTotal - oldRating + rating;
      skill.rating.average = newTotal / skill.rating.count;
      await skill.save();
    }

    await existingReview.populate([
      { path: 'reviewerId', select: 'name avatar' },
      { path: 'skillId', select: 'title category' }
    ]);

    res.json({
      message: 'Review updated successfully',
      review: existingReview
    });
  } catch (error) {
    console.error('Update review error:', error);
    res.status(500).json({ message: 'Error updating review' });
  }
});

// Delete review
router.delete('/:reviewId', authenticate, async (req, res) => {
  try {
    const { reviewId } = req.params;

    const review = await Review.findOne({
      _id: reviewId,
      reviewerId: req.user._id
    });

    if (!review) {
      return res.status(404).json({ message: 'Review not found or not authorized' });
    }

    // Update user's rating (remove this review from average)
    const reviewedUser = await User.findById(review.reviewedUserId);
    if (reviewedUser && reviewedUser.rating.count > 1) {
      const currentTotal = reviewedUser.rating.average * reviewedUser.rating.count;
      const newTotal = currentTotal - review.rating;
      reviewedUser.rating.count -= 1;
      reviewedUser.rating.average = newTotal / reviewedUser.rating.count;
      await reviewedUser.save();
    } else if (reviewedUser) {
      // If this was the only review, reset rating
      reviewedUser.rating.average = 0;
      reviewedUser.rating.count = 0;
      await reviewedUser.save();
    }

    // Update skill's rating
    const skill = await Skill.findById(review.skillId);
    if (skill && skill.rating.count > 1) {
      const currentTotal = skill.rating.average * skill.rating.count;
      const newTotal = currentTotal - review.rating;
      skill.rating.count -= 1;
      skill.rating.average = newTotal / skill.rating.count;
      await skill.save();
    } else if (skill) {
      skill.rating.average = 0;
      skill.rating.count = 0;
      await skill.save();
    }

    await Review.findByIdAndDelete(reviewId);

    res.json({ message: 'Review deleted successfully' });
  } catch (error) {
    console.error('Delete review error:', error);
    res.status(500).json({ message: 'Error deleting review' });
  }
});

// Report review
router.post('/:reviewId/report', authenticate, async (req, res) => {
  try {
    const { reviewId } = req.params;
    const { reason } = req.body;

    const review = await Review.findById(reviewId);
    if (!review) {
      return res.status(404).json({ message: 'Review not found' });
    }

    // Check if user already reported this review
    const existingReport = review.reportedBy.find(
      report => report.userId.toString() === req.user._id.toString()
    );

    if (existingReport) {
      return res.status(400).json({ message: 'You have already reported this review' });
    }

    // Add report
    review.reportedBy.push({
      userId: req.user._id,
      reason,
      reportedAt: new Date()
    });

    review.isReported = true;
    await review.save();

    res.json({ message: 'Review reported successfully' });
  } catch (error) {
    console.error('Report review error:', error);
    res.status(500).json({ message: 'Error reporting review' });
  }
});

// Get reviews for a skill
router.get('/skill/:skillId', validatePagination, async (req, res) => {
  try {
    const { skillId } = req.params;
    const { page = 1, limit = 10 } = req.query;

    const skip = (page - 1) * limit;

    const [reviews, total] = await Promise.all([
      Review.find({ 
        skillId,
        isPublic: true
      })
        .populate('reviewerId', 'name avatar')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      Review.countDocuments({ 
        skillId,
        isPublic: true
      })
    ]);

    res.json({
      reviews,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get skill reviews error:', error);
    res.status(500).json({ message: 'Error fetching skill reviews' });
  }
});

export default router;