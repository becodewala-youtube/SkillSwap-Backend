import { v2 as cloudinary } from 'cloudinary';
import dotenv from 'dotenv';
dotenv.config();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export const uploadToCloudinary = async (file, folder = 'skillswap') => {
  try {
    // Detect file type from base64 string or pass it as a param
    const isImage = file.startsWith('data:image/');

    const options = {
      folder,
      resource_type: isImage ? 'image' : 'raw',
      type: 'upload'
    };

    // Only transform images
    if (isImage) {
      options.transformation = [
        { width: 500, height: 500, crop: 'limit', quality: 'auto' }
      ];
    }

    const result = await cloudinary.uploader.upload(file, options);

    return {
      url: result.secure_url,
      public_id: result.public_id
    };
  } catch (error) {
    throw new Error('Error uploading to Cloudinary: ' + error.message);
  }
};



export const deleteFromCloudinary = async (public_id) => {
  try {
    await cloudinary.uploader.destroy(public_id);
  } catch (error) {
    console.error('Error deleting from Cloudinary:', error);
  }
};

export default cloudinary;