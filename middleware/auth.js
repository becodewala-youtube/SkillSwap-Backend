import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';
import { hashToken } from '../utils/tokens.js';

const extractBearerToken = (authHeader) => {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
};

const verifyAccessToken = async (token) => {
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  if (decoded.type !== 'access' || !decoded.userId) {
    const err = new Error('Invalid token type.');
    err.name = 'InvalidTokenTypeError';
    throw err;
  }

  const user = await User.findById(decoded.userId);
  if (!user || !user.isActive) {
    return null;
  }

  return user;
};

export const authenticate = async (req, res, next) => {
  try {
    const token = extractBearerToken(req.header('Authorization'));
    if (!token) {
      return res.status(401).json({ message: 'Access denied. No token provided.' });
    }

    const user = await verifyAccessToken(token);
    if (!user) {
      return res.status(401).json({ message: 'Invalid token or user not found.' });
    }

    if (!user.isVerified) {
      return res.status(403).json({
        message: 'Please verify your email address to access this feature.',
        requiresVerification: true,
      });
    }

    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Token expired.' });
    }
    return res.status(401).json({ message: 'Invalid token.' });
  }
};

export const authenticateAllowUnverified = async (req, res, next) => {
  try {
    const token = extractBearerToken(req.header('Authorization'));
    if (!token) {
      return res.status(401).json({ message: 'Access denied. No token provided.' });
    }

    const user = await verifyAccessToken(token);
    if (!user) {
      return res.status(401).json({ message: 'Invalid token or user not found.' });
    }

    req.user = user;
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Token expired.' });
    }
    return res.status(401).json({ message: 'Invalid token.' });
  }
};

export const authenticateSocket = async (socket, next) => {
  try {
    const token = socket.handshake?.auth?.token;
    if (!token || typeof token !== 'string') {
      return next(new Error('Authentication error: No token provided'));
    }

    const user = await verifyAccessToken(token);
    if (!user) {
      return next(new Error('Authentication error: Invalid token or user not found'));
    }

    if (!user.isVerified) {
      return next(new Error('Authentication error: Email verification required'));
    }

    socket.userId = user._id.toString();
    socket.user = user;
    next();
  } catch {
    next(new Error('Authentication error: Invalid token'));
  }
};

export const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Access denied. Authentication required.' });
    }

    if (roles.length && !roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Access denied. Insufficient permissions.' });
    }

    next();
  };
};

export const validateRefreshToken = async (req, res, next) => {
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken || typeof refreshToken !== 'string') {
      return res.status(401).json({ message: 'Refresh token required.' });
    }

    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    if (decoded.type !== 'refresh' || !decoded.userId) {
      return res.status(401).json({ message: 'Invalid refresh token.' });
    }

    const tokenHash = hashToken(refreshToken);
    const stored = await RefreshToken.findOne({ tokenHash });
    if (!stored) {
      return res.status(401).json({ message: 'Invalid refresh token.' });
    }

    // Reuse detection: if an already-revoked token is presented, revoke the entire family
    if (stored.revokedAt) {
      await RefreshToken.updateMany(
        { familyId: stored.familyId, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );
      return res.status(401).json({ message: 'Refresh token revoked. Please log in again.' });
    }

    if (stored.expiresAt <= new Date()) {
      return res.status(401).json({ message: 'Refresh token expired.' });
    }

    const user = await User.findById(decoded.userId);
    if (!user || !user.isActive || !user.isVerified) {
      return res.status(401).json({ message: 'Invalid refresh token.' });
    }

    req.user = user;
    req.refreshTokenDoc = stored;
    next();
  } catch {
    return res.status(401).json({ message: 'Invalid refresh token.' });
  }
};