export const SKILL_CATEGORIES = [
  'programming',
  'design',
  'marketing',
  'business',
  'language',
  'music',
  'fitness',
  'cooking',
  'photography',
  'writing',
  'education',
  'art',
  'other',
];

export const PROFICIENCY_LEVELS = ['beginner', 'intermediate', 'advanced', 'expert'];

export const DAYS_OF_WEEK = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

export const REQUEST_STATUSES = [
  'pending',
  'accepted',
  'rejected',
  'completed',
  'cancelled',
];

export const MEETING_TYPES = ['online', 'in-person', 'flexible'];

export const NOTIFICATION_TYPES = [
  'skill_request',
  'request_accepted',
  'request_rejected',
  'request_completed',
  'request_cancelled',
  'message',
  'review_received',
  'skill_endorsed',
  'new_follower',
  'system',
];

export const NOTIFICATION_PRIORITIES = ['low', 'medium', 'high'];

export const MESSAGE_TYPES = ['text', 'image', 'file'];

export const USER_ROLES = ['user', 'moderator', 'admin'];

export const AUTH_PROVIDERS = ['local', 'google'];

export const USER_BADGES = ['verified', 'expert', 'mentor', 'helper'];

export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
];

export const ALLOWED_CHAT_FILE_MIME_TYPES = [
  ...ALLOWED_IMAGE_MIME_TYPES,
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];

export const ACTIVE_EXCHANGE_STATUSES = ['accepted', 'completed'];
