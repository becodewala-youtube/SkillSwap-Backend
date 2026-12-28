import mongoose from 'mongoose';

const skillExchangeRequestSchema = new mongoose.Schema({
  senderId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  receiverId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  senderSkillId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Skill',
    required: true
  },
  receiverSkillId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Skill',
    required: true
  },
  message: {
    type: String,
    maxlength: 500,
    default: ''
  },
  status: {
    type: String,
    enum: ['pending', 'accepted', 'rejected', 'completed', 'cancelled'],
    default: 'pending'
  },
  scheduledDate: {
    type: Date
  },
  duration: {
    type: Number, // Duration in hours
    default: 1
  },
  meetingType: {
    type: String,
    enum: ['online', 'in-person', 'flexible'],
    default: 'online'
  },
  meetingDetails: {
    platform: String, // Zoom, Google Meet, etc.
    link: String,
    location: String, // For in-person meetings
    notes: String
  },
  senderRating: {
    type: Number,
    min: 1,
    max: 5
  },
  receiverRating: {
    type: Number,
    min: 1,
    max: 5
  },
  senderConfirmedCompleted: {
    type: Boolean,
    default: false,
  },
  receiverConfirmedCompleted: {
    type: Boolean,
    default: false,
  },
  completedAt: Date,
  cancelledBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  cancellationReason: String,
  pairKey: {
    type: String,
  },
}, {
  timestamps: true
});

// Helper to build a deterministic key independent of sender/receiver direction
skillExchangeRequestSchema.statics.buildPairKey = function (userA, userB, skillA, skillB) {
  const users = [String(userA), String(userB)].sort();
  const skills = [String(skillA), String(skillB)].sort();
  return `${users[0]}_${users[1]}_${skills[0]}_${skills[1]}`;
};

skillExchangeRequestSchema.index({ senderId: 1, status: 1 });
skillExchangeRequestSchema.index({ receiverId: 1, status: 1 });
skillExchangeRequestSchema.index({ senderSkillId: 1 });
skillExchangeRequestSchema.index({ receiverSkillId: 1 });
skillExchangeRequestSchema.index({ status: 1 });
skillExchangeRequestSchema.index({ createdAt: -1 });
skillExchangeRequestSchema.index({ scheduledDate: 1 });

// Prevent duplicate pending requests in either direction (A->B or B->A)
skillExchangeRequestSchema.index(
  { pairKey: 1, status: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'pending', pairKey: { $type: 'string' } },
  }
);

export default mongoose.model('SkillExchangeRequest', skillExchangeRequestSchema);