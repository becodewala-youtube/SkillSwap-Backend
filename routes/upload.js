import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import {
  uploadStreamToCloudinary,
  deleteFromCloudinary,
  getSignedAssetUrl,
} from '../config/cloudinary.js';
import { authenticate } from '../middleware/auth.js';
import { uploadLimiter } from '../middleware/rateLimiters.js';
import User from '../models/User.js';
import Upload from '../models/Upload.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import {
  ALLOWED_CHAT_FILE_MIME_TYPES,
  ALLOWED_IMAGE_MIME_TYPES,
  ACTIVE_EXCHANGE_STATUSES,
} from '../constants/index.js';
import { hasValidFileSignature } from '../utils/fileValidation.js';

const router = express.Router();

router.use(['/avatar', '/chat-file', '/images'], uploadLimiter);

const createUploader = ({ allowedTypes, maxFileSize }) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxFileSize },
    fileFilter: (req, file, cb) => {
      if (allowedTypes.includes(file.mimetype)) {
        cb(null, true);
      } else {
        const err = new Error('File type not allowed');
        err.statusCode = 400;
        cb(err, false);
      }
    },
  });

const avatarUpload = createUploader({
  allowedTypes: ALLOWED_IMAGE_MIME_TYPES,
  maxFileSize: 5 * 1024 * 1024,
});

const imagesUpload = createUploader({
  allowedTypes: ALLOWED_IMAGE_MIME_TYPES,
  maxFileSize: 5 * 1024 * 1024,
});

const chatFileUpload = createUploader({
  allowedTypes: ALLOWED_CHAT_FILE_MIME_TYPES,
  maxFileSize: 10 * 1024 * 1024,
});

const extractLegacyAvatarPublicId = (avatarUrl) => {
  if (!avatarUrl || !avatarUrl.includes('cloudinary')) return null;
  const uploadMarker = '/upload/';
  const idx = avatarUrl.indexOf(uploadMarker);
  if (idx === -1) return null;
  const afterUpload = avatarUrl.slice(idx + uploadMarker.length).replace(/^v\d+\//, '');
  const dotIdx = afterUpload.lastIndexOf('.');
  return dotIdx === -1 ? afterUpload : afterUpload.slice(0, dotIdx);
};

const getFormatFromMime = (mimeType, resourceType) => {
  if (resourceType === 'raw') return '';
  const map = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
  };
  return map[mimeType] || '';
};

// Upload avatar
router.post('/avatar', authenticate, avatarUpload.single('avatar'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    if (!hasValidFileSignature(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ message: 'Invalid image file content' });
    }

    const result = await uploadStreamToCloudinary(req.file.buffer, {
      folder: 'skillswap/avatars',
      resourceType: 'image',
      deliveryType: 'upload',
      isAvatar: true,
    });

    await Upload.create({
      ownerId: req.user._id,
      publicId: result.public_id,
      url: result.url,
      resourceType: 'image',
      deliveryType: 'upload',
      folder: 'skillswap/avatars',
      purpose: 'avatar',
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      size: req.file.size,
    });

    const user = await User.findById(req.user._id);
    const oldPublicId = user.avatarPublicId || extractLegacyAvatarPublicId(user.avatar);

    user.avatar = result.url;
    user.avatarPublicId = result.public_id;
    await user.save();

    if (oldPublicId && oldPublicId !== result.public_id) {
      try {
        await deleteFromCloudinary(oldPublicId, { resourceType: 'image', deliveryType: 'upload' });
        await Upload.deleteOne({ publicId: oldPublicId, ownerId: req.user._id });
      } catch (error) {
        console.error('Error deleting old avatar:', error);
      }
    }

    res.json({
      message: 'Avatar uploaded successfully',
      avatar: result.url,
      public_id: result.public_id,
    });
  } catch (error) {
    console.error('Upload avatar error:', error);
    res.status(500).json({ message: 'Error uploading avatar' });
  }
});

// Upload private chat file/image bound to an authorized exchange request
router.post('/chat-file', authenticate, chatFileUpload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    const { requestId } = req.body || {};
    if (!requestId || !mongoose.Types.ObjectId.isValid(requestId)) {
      return res.status(400).json({ message: 'Valid requestId is required for chat uploads' });
    }

    const exchangeRequest = await SkillExchangeRequest.findById(requestId);
    if (!exchangeRequest) {
      return res.status(404).json({ message: 'Exchange request not found' });
    }

    const userIdStr = req.user._id.toString();
    const isParticipant =
      exchangeRequest.senderId.toString() === userIdStr ||
      exchangeRequest.receiverId.toString() === userIdStr;
    if (!isParticipant) {
      return res.status(403).json({ message: 'Not authorized to upload files to this chat' });
    }

    if (!ACTIVE_EXCHANGE_STATUSES.includes(exchangeRequest.status)) {
      return res.status(400).json({ message: 'Can only upload files for active exchanges' });
    }

    if (!hasValidFileSignature(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ message: 'File content does not match declared type' });
    }

    const isImage = ALLOWED_IMAGE_MIME_TYPES.includes(req.file.mimetype);
    const resourceType = isImage ? 'image' : 'raw';
    const folder = isImage ? 'skillswap/chat/images' : 'skillswap/chat/files';

    const result = await uploadStreamToCloudinary(req.file.buffer, {
      folder,
      resourceType,
      deliveryType: 'authenticated',
    });

    const uploadDoc = await Upload.create({
      ownerId: req.user._id,
      publicId: result.public_id,
      url: result.url,
      resourceType,
      deliveryType: 'authenticated',
      folder,
      purpose: 'chat',
      requestId: exchangeRequest._id,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      size: req.file.size,
    });

    const signedUrl = getSignedAssetUrl(result.public_id, {
      resourceType,
      deliveryType: 'authenticated',
      format: getFormatFromMime(req.file.mimetype, resourceType),
    });

    res.json({
      message: 'File uploaded successfully',
      file: {
        uploadId: uploadDoc._id,
        url: signedUrl,
        public_id: result.public_id,
        name: req.file.originalname,
        size: req.file.size,
        type: req.file.mimetype,
      },
    });
  } catch (error) {
    console.error('Upload chat file error:', error);
    res.status(500).json({ message: 'Error uploading file' });
  }
});

// Issue signed download URL for an authorized private chat attachment
router.get('/chat-file/:uploadId/url', authenticate, async (req, res) => {
  try {
    const { uploadId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(uploadId)) {
      return res.status(400).json({ message: 'Invalid uploadId' });
    }

    const uploadDoc = await Upload.findOne({ _id: uploadId, purpose: 'chat' });
    if (!uploadDoc || !uploadDoc.requestId) {
      return res.status(404).json({ message: 'File not found' });
    }

    const exchangeRequest = await SkillExchangeRequest.findById(uploadDoc.requestId);
    const userIdStr = req.user._id.toString();
    const isAuthorized =
      exchangeRequest &&
      (exchangeRequest.senderId.toString() === userIdStr ||
        exchangeRequest.receiverId.toString() === userIdStr);

    if (!isAuthorized) {
      return res.status(403).json({ message: 'Not authorized to access this file' });
    }

    const signedUrl = getSignedAssetUrl(uploadDoc.publicId, {
      resourceType: uploadDoc.resourceType,
      deliveryType: uploadDoc.deliveryType,
      format: getFormatFromMime(uploadDoc.mimeType, uploadDoc.resourceType),
    });

    res.json({ url: signedUrl });
  } catch (error) {
    console.error('Get signed chat file URL error:', error);
    res.status(500).json({ message: 'Error generating file URL' });
  }
});

// Upload multiple images with orphan rollback on partial failure
router.post('/images', authenticate, imagesUpload.array('images', 5), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ message: 'No files uploaded' });
    }

    for (const file of req.files) {
      if (!hasValidFileSignature(file.buffer, file.mimetype)) {
        return res.status(400).json({ message: 'One or more files have invalid image content' });
      }
    }

    const settled = await Promise.allSettled(
      req.files.map(async (file) => {
        const result = await uploadStreamToCloudinary(file.buffer, {
          folder: 'skillswap/images',
          resourceType: 'image',
          deliveryType: 'upload',
        });
        return { file, result };
      })
    );

    const succeeded = settled.filter((item) => item.status === 'fulfilled').map((item) => item.value);
    const failed = settled.filter((item) => item.status === 'rejected');

    if (failed.length > 0) {
      await Promise.allSettled(
        succeeded.map(({ result }) =>
          deleteFromCloudinary(result.public_id, { resourceType: 'image', deliveryType: 'upload' })
        )
      );
      return res.status(500).json({ message: 'Error uploading images' });
    }

    await Upload.insertMany(
      succeeded.map(({ file, result }) => ({
        ownerId: req.user._id,
        publicId: result.public_id,
        url: result.url,
        resourceType: 'image',
        deliveryType: 'upload',
        folder: 'skillswap/images',
        purpose: 'image',
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
      }))
    );

    res.json({
      message: 'Images uploaded successfully',
      images: succeeded.map(({ result }) => ({
        url: result.url,
        public_id: result.public_id,
      })),
    });
  } catch (error) {
    console.error('Upload images error:', error);
    res.status(500).json({ message: 'Error uploading images' });
  }
});

// Delete owned asset (prevents IDOR and propagates Cloudinary failures)
router.delete('/image/:publicId', authenticate, async (req, res) => {
  try {
    const decodedPublicId = decodeURIComponent(req.params.publicId);
    const uploadDoc = await Upload.findOne({ publicId: decodedPublicId });

    if (!uploadDoc) {
      return res.status(404).json({ message: 'Asset not found' });
    }

    if (!uploadDoc.ownerId.equals(req.user._id)) {
      return res.status(403).json({ message: 'Not authorized to delete this asset' });
    }

    await deleteFromCloudinary(uploadDoc.publicId, {
      resourceType: uploadDoc.resourceType,
      deliveryType: uploadDoc.deliveryType,
    });

    await Upload.deleteOne({ _id: uploadDoc._id });

    if (uploadDoc.purpose === 'avatar') {
      await User.updateOne(
        { _id: req.user._id, avatarPublicId: uploadDoc.publicId },
        { $set: { avatar: '', avatarPublicId: null } }
      );
    }

    res.json({ message: 'Asset deleted successfully' });
  } catch (error) {
    console.error('Delete image error:', error);
    res.status(500).json({ message: 'Error deleting image' });
  }
});

export default router;