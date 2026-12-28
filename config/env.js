import dotenv from 'dotenv';

dotenv.config();

const DEFAULT_FRONTEND_URL = 'http://localhost:5173';
const MIN_SECRET_LENGTH = 32;

export const isProduction = () => process.env.NODE_ENV === 'production';

export const getAllowedOrigins = () => {
  const configured = process.env.CORS_ORIGINS || process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL;
  return configured
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
};

export const getFrontendUrl = () =>
  (process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL).trim().replace(/\/+$/, '');

export const getGoogleCallbackUrl = () => {
  if (process.env.GOOGLE_CALLBACK_URL) {
    return process.env.GOOGLE_CALLBACK_URL.trim();
  }
  return '/api/auth/google/callback';
};

export const validateEnv = ({ strict = isProduction() } = {}) => {
  const errors = [];
  const warnings = [];

  const requiredVars = ['MONGODB_URI', 'JWT_SECRET', 'JWT_REFRESH_SECRET'];
  for (const name of requiredVars) {
    if (!process.env[name] || !process.env[name].trim()) {
      if (strict) {
        errors.push(`Missing required environment variable: ${name}`);
      } else {
        warnings.push(`Environment variable ${name} is not set`);
      }
    }
  }

  if (
    process.env.JWT_SECRET &&
    process.env.JWT_REFRESH_SECRET &&
    process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET
  ) {
    errors.push('JWT_SECRET and JWT_REFRESH_SECRET must be different values');
  }

  if (strict) {
    for (const secretName of ['JWT_SECRET', 'JWT_REFRESH_SECRET']) {
      const value = process.env[secretName];
      if (value && value.length < MIN_SECRET_LENGTH) {
        errors.push(`${secretName} must be at least ${MIN_SECRET_LENGTH} characters in production`);
      }
    }
  }

  const optionalPairs = [
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
    ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'],
    ['EMAIL_USER', 'EMAIL_PASS'],
  ];

  for (const group of optionalPairs) {
    const present = group.filter((key) => Boolean(process.env[key]?.trim()));
    if (present.length > 0 && present.length < group.length) {
      warnings.push(
        `Partial integration config detected for [${group.join(', ')}]; missing: [${group
          .filter((key) => !present.includes(key))
          .join(', ')}]`
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(`Environment validation failed:\n- ${errors.join('\n- ')}`);
  }

  return { valid: true, warnings };
};
