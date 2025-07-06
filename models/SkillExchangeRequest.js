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
  completedAt: Date,
  cancelledBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  cancellationReason: String
}, {
  timestamps: true
});

// Create indexes programmatically to avoid conflicts
skillExchangeRequestSchema.index({ senderId: 1, status: 1 });
skillExchangeRequestSchema.index({ receiverId: 1, status: 1 });
skillExchangeRequestSchema.index({ status: 1 });
skillExchangeRequestSchema.index({ createdAt: -1 });
skillExchangeRequestSchema.index({ scheduledDate: 1 });

// Create compound index for preventing duplicate pending requests
skillExchangeRequestSchema.index({ 
  senderId: 1, 
  receiverId: 1, 
  senderSkillId: 1, 
  receiverSkillId: 1,
  status: 1 
}, { 
  unique: true,
  partialFilterExpression: { status: 'pending' },
  background: true
});

export default mongoose.model('SkillExchangeRequest', skillExchangeRequestSchema);