import mongoose from 'mongoose';
import {
  DAYS_OF_WEEK,
  PROFICIENCY_LEVELS,
  SKILL_CATEGORIES,
} from '../constants/index.js';

const skillSchema = new mongoose.Schema({
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100,
  },
  description: {
    type: String,
    required: true,
    maxlength: 1000,
  },
  category: {
    type: String,
    required: true,
    enum: SKILL_CATEGORIES,
  },
  proficiency: {
    type: String,
    required: true,
    enum: PROFICIENCY_LEVELS,
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  tags: [{
    type: String,
    trim: true,
    maxlength: 30,
  }],
  availableDays: [{
    type: String,
    enum: DAYS_OF_WEEK,
  }],
  availableTimeSlots: [{
    start: String,
    end: String,
  }],
  endorsements: [{
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    message: {
      type: String,
      maxlength: 200,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  }],
  isVerified: {
    type: Boolean,
    default: false,
  },
  verifiedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
  exchangeCount: {
    type: Number,
    default: 0,
  },
  rating: {
    average: { type: Number, default: 0 },
    count: { type: Number, default: 0 },
  },
  isActive: {
    type: Boolean,
    default: true,
  },
}, {
  timestamps: true,
});

// Schema-declared indexes (replaces brittle runtime checks in config/database.js)
skillSchema.index({ title: 'text', description: 'text', tags: 'text' });
skillSchema.index({ isActive: 1, category: 1, 'rating.average': -1 });
skillSchema.index({ isActive: 1, exchangeCount: -1, 'rating.average': -1 });
skillSchema.index({ userId: 1, isActive: 1 });
skillSchema.index({ proficiency: 1 });
skillSchema.index({ createdAt: -1 });

skillSchema.methods.updateRating = function (newRating) {
  const currentTotal = this.rating.average * this.rating.count;
  this.rating.count += 1;
  this.rating.average = (currentTotal + newRating) / this.rating.count;
};

export default mongoose.model('Skill', skillSchema);