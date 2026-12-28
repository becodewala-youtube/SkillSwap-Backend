import mongoose from 'mongoose';

const callLogSchema = new mongoose.Schema({
  callId: {
    type: String,
    required: true,
    unique: true,
  },
  requestId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SkillExchangeRequest',
    required: true,
  },
  callerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  calleeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  callType: {
    type: String,
    enum: ['audio', 'video'],
    default: 'video',
  },
  status: {
    type: String,
    enum: ['ringing', 'connected', 'missed', 'rejected', 'ended'],
    default: 'ringing',
  },
  startedAt: {
    type: Date,
    default: Date.now,
  },
  connectedAt: Date,
  endedAt: Date,
  durationSeconds: {
    type: Number,
    default: 0,
    min: 0,
  },
}, {
  timestamps: true,
});

callLogSchema.index({ callerId: 1, createdAt: -1 });
callLogSchema.index({ calleeId: 1, createdAt: -1 });
callLogSchema.index({ requestId: 1, createdAt: -1 });

export default mongoose.model('CallLog', callLogSchema);
