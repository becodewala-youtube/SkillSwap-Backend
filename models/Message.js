import mongoose from 'mongoose';
import { MESSAGE_TYPES } from '../constants/index.js';

const attachmentSchema = new mongoose.Schema({
  uploadId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Upload',
  },
  url: String,
  name: {
    type: String,
    maxlength: 255,
  },
  size: {
    type: Number,
    min: 0,
  },
  type: String,
}, { _id: false });

const messageSchema = new mongoose.Schema({
  senderId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  receiverId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  requestId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SkillExchangeRequest',
    required: true,
  },
  content: {
    type: String,
    required: true,
    maxlength: 1000,
  },
  messageType: {
    type: String,
    enum: MESSAGE_TYPES,
    default: 'text',
  },
  attachment: {
    type: attachmentSchema,
    default: null,
  },
  isRead: {
    type: Boolean,
    default: false,
  },
  readAt: Date,
  isDelivered: {
    type: Boolean,
    default: false,
  },
  deliveredAt: Date,
  isEdited: {
    type: Boolean,
    default: false,
  },
  editedAt: Date,
  timestamp: {
    type: Date,
    default: Date.now,
  },
}, {
  timestamps: true,
});

messageSchema.index({ requestId: 1, timestamp: -1 });
messageSchema.index({ requestId: 1, receiverId: 1, isRead: 1 });
messageSchema.index({ senderId: 1, receiverId: 1 });
messageSchema.index({ receiverId: 1, isRead: 1 });

export default mongoose.model('Message', messageSchema);