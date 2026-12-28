import { body, param, query, validationResult } from 'express-validator';
import {
  DAYS_OF_WEEK,
  MEETING_TYPES,
  MESSAGE_TYPES,
  PROFICIENCY_LEVELS,
  REQUEST_STATUSES,
  SKILL_CATEGORIES,
} from '../constants/index.js';
import { isSafeHttpUrl } from '../utils/sanitize.js';

const MAX_BCRYPT_BYTES = 72;

const passwordStrengthRule = (fieldName = 'password') =>
  body(fieldName)
    .isString()
    .withMessage('Password must be a string')
    .isLength({ min: 6 })
    .withMessage('Password must be at least 6 characters long')
    .custom((val) => Buffer.byteLength(val, 'utf8') <= MAX_BCRYPT_BYTES)
    .withMessage(`Password must not exceed ${MAX_BCRYPT_BYTES} bytes`)
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
    .withMessage('Password must contain at least one lowercase letter, one uppercase letter, and one number');

export const handleValidation = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      message: 'Validation failed',
      errors: errors.array(),
    });
  }
  next();
};

export const validateRegister = [
  body('name')
    .isString()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters'),
  body('email')
    .isString()
    .trim()
    .isEmail()
    .normalizeEmail()
    .withMessage('Please provide a valid email'),
  passwordStrengthRule('password'),
  handleValidation,
];

export const validateLogin = [
  body('email')
    .isString()
    .trim()
    .isEmail()
    .normalizeEmail()
    .withMessage('Please provide a valid email'),
  body('password')
    .isString()
    .notEmpty()
    .withMessage('Password is required')
    .custom((val) => Buffer.byteLength(val, 'utf8') <= MAX_BCRYPT_BYTES)
    .withMessage(`Password must not exceed ${MAX_BCRYPT_BYTES} bytes`),
  handleValidation,
];

export const validateForgotPassword = [
  body('email')
    .isString()
    .trim()
    .isEmail()
    .normalizeEmail()
    .withMessage('Please provide a valid email'),
  handleValidation,
];

export const validateResetPassword = [
  passwordStrengthRule('password'),
  handleValidation,
];

export const validateChangePassword = [
  body('currentPassword')
    .isString()
    .notEmpty()
    .withMessage('Current password is required'),
  passwordStrengthRule('newPassword'),
  handleValidation,
];

export const validateUpdateProfile = [
  body('name')
    .optional()
    .isString()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Name must be between 2 and 100 characters'),
  body('bio')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Bio must not exceed 500 characters'),
  body('location')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 100 })
    .withMessage('Location must not exceed 100 characters'),
  body('availability')
    .optional()
    .isArray({ max: 14 })
    .withMessage('Availability must be an array (max 14 entries)'),
  body('availability.*.day')
    .optional()
    .isIn(DAYS_OF_WEEK)
    .withMessage('Invalid availability day'),
  body('availability.*.timeSlots')
    .optional()
    .isArray({ max: 10 })
    .withMessage('Time slots must be an array (max 10 entries)'),
  body('availability.*.timeSlots.*.start')
    .optional()
    .isString()
    .matches(/^([01]\d|2[0-3]):[0-5]\d$/)
    .withMessage('Start time must be in HH:MM format'),
  body('availability.*.timeSlots.*.end')
    .optional()
    .isString()
    .matches(/^([01]\d|2[0-3]):[0-5]\d$/)
    .withMessage('End time must be in HH:MM format'),
  body('preferences')
    .optional()
    .isObject()
    .withMessage('Preferences must be an object'),
  body('preferences.darkMode').optional().isBoolean().withMessage('darkMode must be a boolean'),
  body('preferences.language')
    .optional()
    .isString()
    .trim()
    .isLength({ min: 2, max: 10 })
    .withMessage('Language must be 2-10 characters'),
  body('preferences.emailNotifications')
    .optional()
    .isBoolean()
    .withMessage('emailNotifications must be a boolean'),
  body('preferences.pushNotifications')
    .optional()
    .isBoolean()
    .withMessage('pushNotifications must be a boolean'),
  handleValidation,
];

export const validateSkill = [
  body('title')
    .isString()
    .trim()
    .isLength({ min: 2, max: 100 })
    .withMessage('Title must be between 2 and 100 characters'),
  body('description')
    .isString()
    .trim()
    .isLength({ min: 10, max: 1000 })
    .withMessage('Description must be between 10 and 1000 characters'),
  body('category')
    .isIn(SKILL_CATEGORIES)
    .withMessage('Invalid category'),
  body('proficiency')
    .isIn(PROFICIENCY_LEVELS)
    .withMessage('Invalid proficiency level'),
  body('tags')
    .optional()
    .isArray({ max: 20 })
    .withMessage('Tags must be an array (max 20 tags)'),
  body('tags.*')
    .optional()
    .isString()
    .trim()
    .isLength({ min: 1, max: 30 })
    .withMessage('Each tag must be between 1 and 30 characters'),
  body('availableDays')
    .optional()
    .isArray({ max: 7 })
    .withMessage('availableDays must be an array'),
  body('availableDays.*')
    .optional()
    .isIn(DAYS_OF_WEEK)
    .withMessage('Invalid day in availableDays'),
  body('availableTimeSlots')
    .optional()
    .isArray({ max: 10 })
    .withMessage('availableTimeSlots must be an array (max 10)'),
  body('availableTimeSlots.*.start')
    .optional()
    .isString()
    .matches(/^([01]\d|2[0-3]):[0-5]\d$/)
    .withMessage('Start time must be in HH:MM format'),
  body('availableTimeSlots.*.end')
    .optional()
    .isString()
    .matches(/^([01]\d|2[0-3]):[0-5]\d$/)
    .withMessage('End time must be in HH:MM format'),
  handleValidation,
];

export const validateSkillPatch = [
  body('title').optional().isString().trim().isLength({ min: 2, max: 100 }),
  body('description').optional().isString().trim().isLength({ min: 10, max: 1000 }),
  body('category').optional().isIn(SKILL_CATEGORIES),
  body('proficiency').optional().isIn(PROFICIENCY_LEVELS),
  body('tags').optional().isArray({ max: 20 }),
  body('tags.*').optional().isString().trim().isLength({ min: 1, max: 30 }),
  body('availableDays').optional().isArray({ max: 7 }),
  body('availableDays.*').optional().isIn(DAYS_OF_WEEK),
  body('availableTimeSlots').optional().isArray({ max: 10 }),
  body('availableTimeSlots.*.start').optional().isString().matches(/^([01]\d|2[0-3]):[0-5]\d$/),
  body('availableTimeSlots.*.end').optional().isString().matches(/^([01]\d|2[0-3]):[0-5]\d$/),
  handleValidation,
];

export const validateSkillRequest = [
  body('receiverSkillId').isMongoId().withMessage('Invalid receiver skill ID'),
  body('senderSkillId').isMongoId().withMessage('Invalid sender skill ID'),
  body('message')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Message must not exceed 500 characters'),
  body('scheduledDate').optional().isISO8601().withMessage('Invalid date format'),
  body('duration').optional().isInt({ min: 1, max: 8 }).toInt().withMessage('Duration must be between 1 and 8 hours'),
  body('meetingType').optional().isIn(MEETING_TYPES).withMessage('Invalid meeting type'),
  handleValidation,
];

export const validateAcceptRequest = [
  body('scheduledDate').optional().isISO8601().withMessage('Invalid date format'),
  body('meetingDetails').optional().isObject().withMessage('meetingDetails must be an object'),
  body('meetingDetails.platform').optional().isString().trim().isLength({ max: 100 }),
  body('meetingDetails.location').optional().isString().trim().isLength({ max: 200 }),
  body('meetingDetails.notes').optional().isString().trim().isLength({ max: 500 }),
  body('meetingDetails.link')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 })
    .custom((value) => !value || isSafeHttpUrl(value))
    .withMessage('Meeting link must use http:// or https://'),
  handleValidation,
];

export const validateReason = [
  body('reason')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 500 })
    .withMessage('Reason must not exceed 500 characters'),
  handleValidation,
];

export const validateRequestStatusQuery = [
  query('status')
    .optional()
    .isString()
    .isIn(REQUEST_STATUSES)
    .withMessage('Invalid status filter'),
  handleValidation,
];

export const validateReview = [
  body('rating').isInt({ min: 1, max: 5 }).toInt().withMessage('Rating must be between 1 and 5'),
  body('review')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 1000 })
    .withMessage('Review must not exceed 1000 characters'),
  body('categories.communication').optional().isInt({ min: 1, max: 5 }).toInt(),
  body('categories.punctuality').optional().isInt({ min: 1, max: 5 }).toInt(),
  body('categories.knowledge').optional().isInt({ min: 1, max: 5 }).toInt(),
  body('categories.helpfulness').optional().isInt({ min: 1, max: 5 }).toInt(),
  handleValidation,
];

export const validateCreateReview = [
  body('requestId').isMongoId().withMessage('Invalid request ID'),
  ...validateReview,
];

export const validateMessage = [
  body('requestId').isMongoId().withMessage('Invalid request ID'),
  body('content')
    .isString()
    .trim()
    .isLength({ min: 1, max: 1000 })
    .withMessage('Content must be between 1 and 1000 characters'),
  body('messageType').optional().isIn(MESSAGE_TYPES).withMessage('Invalid message type'),
  body('attachment').optional({ nullable: true }).isObject().withMessage('Invalid attachment'),
  body('attachment.url')
    .optional()
    .isString()
    .custom((value) => isSafeHttpUrl(value))
    .withMessage('Attachment URL must use http:// or https://'),
  body('attachment.name').optional().isString().trim().isLength({ max: 255 }),
  body('attachment.size').optional().isInt({ min: 0, max: 25 * 1024 * 1024 }).toInt(),
  body('attachment.type').optional().isString().trim().isLength({ max: 100 }),
  handleValidation,
];

export const validateEndorsement = [
  body('message')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 200 })
    .withMessage('Endorsement message must not exceed 200 characters'),
  handleValidation,
];

export const validateCategoryParam = [
  param('category').isIn(SKILL_CATEGORIES).withMessage('Invalid category'),
  handleValidation,
];

export const validatePagination = [
  query('page')
    .optional()
    .isInt({ min: 1, max: 10000 })
    .toInt()
    .withMessage('Page must be a positive integer'),
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 })
    .toInt()
    .withMessage('Limit must be between 1 and 100'),
  handleValidation,
];

export const validateSearch = [
  query('q')
    .optional()
    .isString()
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('Search query must be between 1 and 100 characters'),
  query('location')
    .optional()
    .isString()
    .trim()
    .isLength({ max: 100 })
    .withMessage('Location must not exceed 100 characters'),
  query('category').optional().isIn(SKILL_CATEGORIES).withMessage('Invalid category'),
  query('proficiency').optional().isIn(PROFICIENCY_LEVELS).withMessage('Invalid proficiency level'),
  handleValidation,
];

export const validateObjectId = (paramName) => [
  param(paramName).isMongoId().withMessage(`Invalid ${paramName}`),
  handleValidation,
];