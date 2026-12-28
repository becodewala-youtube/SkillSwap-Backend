import mongoose from 'mongoose';
import User from '../models/User.js';
import Skill from '../models/Skill.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Message from '../models/Message.js';
import Review from '../models/Review.js';
import Notification from '../models/Notification.js';
import Upload from '../models/Upload.js';
import OAuthCode from '../models/OAuthCode.js';
import RefreshToken from '../models/RefreshToken.js';
import Follow from '../models/Follow.js';
import Block from '../models/Block.js';
import Report from '../models/Report.js';
import CallLog from '../models/CallLog.js';
import { logger } from '../utils/logger.js';

const ALL_MODELS = [
  User,
  Skill,
  SkillExchangeRequest,
  Message,
  Review,
  Notification,
  Upload,
  OAuthCode,
  RefreshToken,
  Follow,
  Block,
  Report,
  CallLog,
];

let listenersRegistered = false;

const registerConnectionListeners = () => {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on('error', (err) => {
    logger.error({ err }, 'MongoDB connection error');
  });
  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected');
  });
  mongoose.connection.on('reconnected', () => {
    logger.info('MongoDB reconnected');
  });
};

const connectDB = async ({ ensureIndexes = true } = {}) => {
  registerConnectionListeners();

  const conn = await mongoose.connect(process.env.MONGODB_URI);
  logger.info({ host: conn.connection.host }, 'MongoDB connected');

  if (ensureIndexes) {
    await Promise.all(ALL_MODELS.map((Model) => Model.createIndexes()));
    logger.info('MongoDB indexes verified');
  }

  return conn;
};

export const disconnectDB = async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected gracefully');
  }
};

export const isDatabaseReady = () => mongoose.connection.readyState === 1;

export default connectDB;