import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { AUTH_PROVIDERS, DAYS_OF_WEEK, USER_BADGES, USER_ROLES } from '../constants/index.js';

const userSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100,
  },
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
  },
  password: {
    type: String,
    select: false,
    required: function () {
      return !this.googleId;
    },
    minlength: 6,
  },
  googleId: {
    type: String,
    unique: true,
    sparse: true,
    select: false,
  },
  providers: {
    type: [{ type: String, enum: AUTH_PROVIDERS }],
    default: ['local'],
  },
  role: {
    type: String,
    enum: USER_ROLES,
    default: 'user',
  },
  avatar: {
    type: String,
    default: '',
  },
  avatarPublicId: {
    type: String,
    default: null,
  },
  bio: {
    type: String,
    maxlength: 500,
    default: '',
  },
  location: {
    type: String,
    maxlength: 100,
    default: '',
  },
  skills: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Skill',
  }],
  rating: {
    average: { type: Number, default: 0 },
    count: { type: Number, default: 0 },
  },
  preferences: {
    darkMode: { type: Boolean, default: false },
    language: { type: String, default: 'en' },
    emailNotifications: { type: Boolean, default: true },
    pushNotifications: { type: Boolean, default: true },
  },
  availability: [{
    day: { type: String, enum: DAYS_OF_WEEK },
    timeSlots: [{
      start: String,
      end: String,
    }],
  }],
  badges: [{
    type: { type: String, enum: USER_BADGES },
    skill: String,
    issuedAt: { type: Date, default: Date.now },
  }],
  isVerified: {
    type: Boolean,
    default: false,
  },
  verificationToken: {
    type: String,
    select: false,
  },
  verificationTokenExpires: {
    type: Date,
    select: false,
  },
  resetPasswordToken: {
    type: String,
    select: false,
  },
  resetPasswordExpires: {
    type: Date,
    select: false,
  },
  refreshToken: {
    type: String,
    select: false,
  },
  lastLogin: Date,
  isActive: {
    type: Boolean,
    default: true,
  },
}, {
  timestamps: true,
});

userSchema.index({ skills: 1 });
userSchema.index({ 'rating.average': -1 });
userSchema.index({ location: 1 });
userSchema.index({ verificationToken: 1 }, { sparse: true });
userSchema.index({ resetPasswordToken: 1 }, { sparse: true });

// Mongoose 9 async pre-save hook (no next callback)
userSchema.pre('save', async function () {
  if (!this.isModified('password') || !this.password) return;
  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  if (!this.password || !candidatePassword) return false;
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.methods.updateRating = function (newRating) {
  const currentTotal = this.rating.average * this.rating.count;
  this.rating.count += 1;
  this.rating.average = (currentTotal + newRating) / this.rating.count;
};

// Explicit allowlist for unauthenticated / cross-user profile views (no PII/tokens)
userSchema.methods.getPublicProfile = function () {
  return {
    _id: this._id,
    name: this.name,
    avatar: this.avatar,
    bio: this.bio,
    location: this.location,
    skills: this.skills,
    rating: this.rating,
    badges: this.badges,
    availability: this.availability,
    createdAt: this.createdAt,
  };
};

// Safe self-profile allowlist for /me, /login, and /oauth/exchange (excludes tokens & secrets)
userSchema.methods.getAuthProfile = function () {
  return {
    _id: this._id,
    name: this.name,
    email: this.email,
    avatar: this.avatar,
    bio: this.bio,
    location: this.location,
    skills: this.skills,
    rating: this.rating,
    badges: this.badges,
    preferences: this.preferences,
    availability: this.availability,
    isVerified: this.isVerified,
    providers: this.providers,
    role: this.role,
    lastLogin: this.lastLogin,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

export default mongoose.model('User', userSchema);