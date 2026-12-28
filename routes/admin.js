import express from 'express';
import { body } from 'express-validator';
import Report from '../models/Report.js';
import Review from '../models/Review.js';
import Skill from '../models/Skill.js';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { handleValidation, validateObjectId, validatePagination } from '../middleware/validation.js';
import { asyncHandler } from '../utils/errors.js';

const router = express.Router();

router.use(authenticate);

// List open/filtered user reports & reported reviews (moderators and admins)
router.get('/reports', authorize('moderator', 'admin'), validatePagination, asyncHandler(async (req, res) => {
  const page = req.query.page || 1;
  const limit = req.query.limit || 20;
  const skip = (page - 1) * limit;

  const statusFilter = ['open', 'resolved', 'dismissed'].includes(req.query.status)
    ? req.query.status
    : 'open';

  const [userReports, totalUserReports, reportedReviews] = await Promise.all([
    Report.find({ status: statusFilter })
      .populate('reporterId', 'name avatar')
      .populate('targetUserId', 'name avatar isActive')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Report.countDocuments({ status: statusFilter }),
    Review.find({ isReported: true, adminReviewed: false })
      .populate('reviewerId', 'name avatar')
      .populate('reviewedUserId', 'name avatar')
      .sort({ updatedAt: -1 })
      .limit(limit),
  ]);

  res.json({
    userReports,
    reportedReviews,
    pagination: { page, limit, total: totalUserReports, pages: Math.ceil(totalUserReports / limit) },
  });
}));

// Resolve or dismiss a user report
router.patch(
  '/reports/:reportId',
  authorize('moderator', 'admin'),
  validateObjectId('reportId'),
  [
    body('status').isIn(['resolved', 'dismissed']),
    body('resolutionNotes').optional().isString().trim().isLength({ max: 500 }),
    handleValidation,
  ],
  asyncHandler(async (req, res) => {
    const report = await Report.findByIdAndUpdate(
      req.params.reportId,
      {
        $set: {
          status: req.body.status,
          resolutionNotes: req.body.resolutionNotes || '',
          reviewedBy: req.user._id,
          resolvedAt: new Date(),
        },
      },
      { returnDocument: 'after', runValidators: true }
    );

    if (!report) {
      return res.status(404).json({ message: 'Report not found' });
    }

    res.json({ message: 'Report updated', report });
  })
);

// Resolve a reported review
router.patch(
  '/reviews/:reviewId/resolve',
  authorize('moderator', 'admin'),
  validateObjectId('reviewId'),
  [
    body('hide').optional().isBoolean(),
    body('adminNotes').optional().isString().trim().isLength({ max: 500 }),
    handleValidation,
  ],
  asyncHandler(async (req, res) => {
    const updates = {
      adminReviewed: true,
      adminNotes: req.body.adminNotes || '',
    };
    if (req.body.hide === true) {
      updates.isPublic = false;
    }

    const review = await Review.findByIdAndUpdate(
      req.params.reviewId,
      { $set: updates },
      { returnDocument: 'after' }
    );

    if (!review) {
      return res.status(404).json({ message: 'Review not found' });
    }

    res.json({ message: 'Review moderation completed', review });
  })
);

// Admin: verify or unverify a skill
router.patch(
  '/skills/:skillId/verify',
  authorize('admin'),
  validateObjectId('skillId'),
  [body('isVerified').isBoolean(), handleValidation],
  asyncHandler(async (req, res) => {
    const skill = await Skill.findByIdAndUpdate(
      req.params.skillId,
      {
        $set: {
          isVerified: req.body.isVerified,
          verifiedBy: req.body.isVerified ? req.user._id : null,
        },
      },
      { returnDocument: 'after' }
    );

    if (!skill) {
      return res.status(404).json({ message: 'Skill not found' });
    }

    res.json({ message: 'Skill verification updated', skill });
  })
);

// Admin: suspend or reactivate a user
router.patch(
  '/users/:userId/status',
  authorize('admin'),
  validateObjectId('userId'),
  [body('isActive').isBoolean(), handleValidation],
  asyncHandler(async (req, res) => {
    const user = await User.findByIdAndUpdate(
      req.params.userId,
      { $set: { isActive: req.body.isActive } },
      { returnDocument: 'after' }
    );

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (!req.body.isActive) {
      await RefreshToken.updateMany(
        { userId: user._id, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );
    }

    res.json({ message: 'User status updated', user: user.getAuthProfile() });
  })
);

export default router;
