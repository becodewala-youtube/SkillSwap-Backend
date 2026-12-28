import mongoose from 'mongoose';

const uploadSchema = new mongoose.Schema({
  ownerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  publicId: {
    type: String,
    required: true,
    unique: true,
  },
  url: {
    type: String,
    required: true,
  },
  resourceType: {
    type: String,
    enum: ['image', 'raw'],
    required: true,
  },
  deliveryType: {
    type: String,
    enum: ['upload', 'authenticated'],
    default: 'upload',
  },
  folder: {
    type: String,
    required: true,
  },
  purpose: {
    type: String,
    enum: ['avatar', 'image', 'chat'],
    required: true,
  },
  requestId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SkillExchangeRequest',
    default: null,
  },
  originalName: {
    type: String,
    maxlength: 255,
  },
  mimeType: {
    type: String,
    required: true,
  },
  size: {
    type: Number,
    required: true,
    min: 0,
  },
}, {
  timestamps: true,
});

uploadSchema.index({ ownerId: 1, purpose: 1, createdAt: -1 });
uploadSchema.index({ requestId: 1 });

export default mongoose.model('Upload', uploadSchema);
