import { v2 as cloudinary } from 'cloudinary';
import dotenv from 'dotenv';

dotenv.config();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export const uploadStreamToCloudinary = (
  buffer,
  { folder = 'skillswap', resourceType = 'image', deliveryType = 'upload', isAvatar = false } = {}
) => {
  return new Promise((resolve, reject) => {
    const options = {
      folder,
      resource_type: resourceType,
      type: deliveryType,
    };

    if (resourceType === 'image') {
      options.transformation = isAvatar
        ? [{ width: 500, height: 500, crop: 'limit', quality: 'auto' }]
        : [{ width: 1600, height: 1600, crop: 'limit', quality: 'auto' }];
    }

    const stream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) {
        return reject(new Error(`Error uploading to Cloudinary: ${error.message}`));
      }
      resolve({
        url: result.secure_url,
        public_id: result.public_id,
        resource_type: result.resource_type,
        type: result.type,
      });
    });

    stream.end(buffer);
  });
};

export const getSignedAssetUrl = (
  publicId,
  { resourceType = 'image', deliveryType = 'authenticated', format = '', expiresInSeconds = 300 } = {}
) => {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return cloudinary.utils.private_download_url(publicId, format, {
    resource_type: resourceType,
    type: deliveryType,
    expires_at: expiresAt,
  });
};

export const deleteFromCloudinary = async (
  publicId,
  { resourceType = 'image', deliveryType = 'upload' } = {}
) => {
  const result = await cloudinary.uploader.destroy(publicId, {
    resource_type: resourceType,
    type: deliveryType,
    invalidate: true,
  });

  if (!result || (result.result !== 'ok' && result.result !== 'not found')) {
    throw new Error(`Cloudinary deletion failed for ${publicId}: ${result?.result || 'unknown'}`);
  }

  return result;
};

export default cloudinary;