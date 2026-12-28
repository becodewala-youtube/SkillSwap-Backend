import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import passport from 'passport';
import User from '../models/User.js';
import OAuthCode from '../models/OAuthCode.js';
import RefreshToken from '../models/RefreshToken.js';
import {
  authenticate,
  authenticateAllowUnverified,
  validateRefreshToken,
} from '../middleware/auth.js';
import { authLimiter, emailLimiter } from '../middleware/rateLimiters.js';
import {
  validateRegister,
  validateLogin,
  validateForgotPassword,
  validateResetPassword,
  validateChangePassword,
} from '../middleware/validation.js';
import {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
} from '../utils/email.js';
import { normalizeEmailForLookup } from '../utils/emailNormalize.js';
import { generateOpaqueToken, hashToken, parseDurationMs } from '../utils/tokens.js';
import { getFrontendUrl, isProduction } from '../config/env.js';
import { isGoogleOAuthConfigured } from '../config/passport.js';

const router = express.Router();

const OAUTH_STATE_COOKIE = 'oauth_state';
const OAUTH_CODE_TTL_MS = 60_000;
const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const DEFAULT_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Dummy hash used to equalize login timing when a user record does not exist
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('dummy-timing-equalizer-pass-1', 12);

const parseCookies = (cookieHeader = '') => {
  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();
    cookies[key] = decodeURIComponent(value);
  }
  return cookies;
};

const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const issueSessionTokens = async (userId, { userAgent = '', familyId = crypto.randomUUID() } = {}) => {
  const accessToken = jwt.sign(
    { userId, type: 'access', jti: crypto.randomUUID() },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRE || '15m' }
  );

  const refreshExpire = process.env.JWT_REFRESH_EXPIRE || '7d';
  const refreshToken = jwt.sign(
    { userId, type: 'refresh', jti: crypto.randomUUID() },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: refreshExpire }
  );

  const ttlMs = parseDurationMs(refreshExpire, DEFAULT_REFRESH_TTL_MS);
  await RefreshToken.create({
    userId,
    tokenHash: hashToken(refreshToken),
    familyId,
    userAgent: String(userAgent || '').slice(0, 512),
    expiresAt: new Date(Date.now() + ttlMs),
  });

  return { accessToken, refreshToken };
};

// Register
router.post('/register', authLimiter, validateRegister, async (req, res) => {
  try {
    const { name, password } = req.body;
    const email = normalizeEmailForLookup(req.body.email);

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(409).json({ message: 'User already exists with this email' });
    }

    const rawVerificationToken = generateOpaqueToken(32);

    const user = new User({
      name,
      email,
      password,
      providers: ['local'],
      verificationToken: hashToken(rawVerificationToken),
      verificationTokenExpires: new Date(Date.now() + VERIFICATION_TTL_MS),
    });

    await user.save();

    try {
      await sendVerificationEmail(user.email, user.name, rawVerificationToken);
    } catch (emailError) {
      console.error('Error sending verification email:', emailError);
    }

    res.status(201).json({
      message: 'User registered successfully. Please check your email for verification.',
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        isVerified: user.isVerified,
      },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({ message: 'User already exists with this email' });
    }
    console.error('Registration error:', error);
    res.status(500).json({ message: 'Error registering user' });
  }
});

// Resend email verification
router.post('/resend-verification', emailLimiter, validateForgotPassword, async (req, res) => {
  const genericMsg = 'If an unverified account with that email exists, a verification link has been sent.';
  try {
    const email = normalizeEmailForLookup(req.body.email);
    const user = await User.findOne({ email, isActive: true }).select(
      '+verificationToken +verificationTokenExpires'
    );

    if (!user || user.isVerified) {
      return res.json({ message: genericMsg });
    }

    const rawVerificationToken = generateOpaqueToken(32);
    user.verificationToken = hashToken(rawVerificationToken);
    user.verificationTokenExpires = new Date(Date.now() + VERIFICATION_TTL_MS);
    await user.save();

    try {
      await sendVerificationEmail(user.email, user.name, rawVerificationToken);
    } catch (emailError) {
      console.error('Error resending verification email:', emailError);
    }

    return res.json({ message: genericMsg });
  } catch (error) {
    console.error('Resend verification error:', error);
    return res.status(500).json({ message: 'Error processing request' });
  }
});

// Login
router.post('/login', authLimiter, validateLogin, async (req, res) => {
  try {
    const email = normalizeEmailForLookup(req.body.email);
    const { password } = req.body;

    const user = await User.findOne({ email }).select('+password');
    if (!user || !user.isActive || !user.password) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const isValidPassword = await user.comparePassword(password);
    if (!isValidPassword) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (!user.isVerified) {
      return res.status(403).json({
        message: 'Please verify your email address before logging in.',
        requiresVerification: true,
      });
    }

    const { accessToken, refreshToken } = await issueSessionTokens(user._id, {
      userAgent: req.get('user-agent'),
    });

    user.lastLogin = new Date();
    await user.save();

    res.json({
      message: 'Login successful',
      accessToken,
      refreshToken,
      user: user.getAuthProfile(),
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Error logging in' });
  }
});

// Google OAuth Step 1
router.get('/google', (req, res, next) => {
  if (!isGoogleOAuthConfigured()) {
    return res.status(503).json({ message: 'Google OAuth is not configured on this server.' });
  }

  const state = generateOpaqueToken(24);
  res.cookie(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    secure: isProduction(),
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000,
    path: '/api/auth/google/callback',
  });

  return passport.authenticate('google', {
    scope: ['profile', 'email'],
    prompt: 'select_account',
    state,
  })(req, res, next);
});

// Google OAuth Step 2
router.get('/google/callback', (req, res, next) => {
  const frontendUrl = getFrontendUrl();
  const errorRedirect = `${frontendUrl}/login?error=oauth_failed`;

  if (!isGoogleOAuthConfigured()) {
    return res.redirect(errorRedirect);
  }

  const cookies = parseCookies(req.headers.cookie);
  const expectedState = cookies[OAUTH_STATE_COOKIE];
  const receivedState = req.query.state;

  res.clearCookie(OAUTH_STATE_COOKIE, { path: '/api/auth/google/callback' });

  if (!expectedState || !receivedState || !safeEqual(expectedState, String(receivedState))) {
    return res.redirect(errorRedirect);
  }

  return passport.authenticate(
    'google',
    { session: false, failureRedirect: errorRedirect },
    async (err, user) => {
      if (err || !user) {
        if (err) console.error('Google OAuth callback error:', err);
        return res.redirect(errorRedirect);
      }

      try {
        if (!user.isVerified) {
          user.isVerified = true;
          await user.save();
          try {
            await sendWelcomeEmail(user.email, user.name, {
              emailNotifications: user.preferences?.emailNotifications !== false,
            });
          } catch (emailError) {
            console.error('Error sending welcome email:', emailError);
          }
        }

        const rawCode = generateOpaqueToken(32);
        await OAuthCode.create({
          codeHash: hashToken(rawCode),
          userId: user._id,
          expiresAt: new Date(Date.now() + OAUTH_CODE_TTL_MS),
        });

        return res.redirect(`${frontendUrl}/login?code=${rawCode}`);
      } catch (callbackError) {
        console.error('Google OAuth callback error:', callbackError);
        return res.redirect(errorRedirect);
      }
    }
  )(req, res, next);
});

// Exchange short-lived one-time OAuth code for tokens
router.post('/oauth/exchange', authLimiter, async (req, res) => {
  try {
    const { code } = req.body || {};
    if (!code || typeof code !== 'string') {
      return res.status(400).json({ message: 'Valid OAuth exchange code is required' });
    }

    const oauthCode = await OAuthCode.findOneAndDelete({
      codeHash: hashToken(code),
      expiresAt: { $gt: new Date() },
    });

    if (!oauthCode) {
      return res.status(401).json({ message: 'Invalid or expired OAuth code' });
    }

    const user = await User.findById(oauthCode.userId);
    if (!user || !user.isActive || !user.isVerified) {
      return res.status(401).json({ message: 'Account not available' });
    }

    const { accessToken, refreshToken } = await issueSessionTokens(user._id, {
      userAgent: req.get('user-agent'),
    });

    user.lastLogin = new Date();
    await user.save();

    res.json({
      message: 'Login successful',
      accessToken,
      refreshToken,
      user: user.getAuthProfile(),
    });
  } catch (error) {
    console.error('OAuth exchange error:', error);
    res.status(500).json({ message: 'Error completing OAuth login' });
  }
});

// Rotate refresh token within same family
router.post('/refresh', authLimiter, validateRefreshToken, async (req, res) => {
  try {
    const oldTokenDoc = req.refreshTokenDoc;
    oldTokenDoc.revokedAt = new Date();
    await oldTokenDoc.save();

    const { accessToken, refreshToken } = await issueSessionTokens(req.user._id, {
      userAgent: req.get('user-agent'),
      familyId: oldTokenDoc.familyId,
    });

    res.json({ accessToken, refreshToken });
  } catch (error) {
    console.error('Token refresh error:', error);
    res.status(500).json({ message: 'Error refreshing token' });
  }
});

// Logout current device (or all if no refreshToken supplied)
router.post('/logout', authenticateAllowUnverified, async (req, res) => {
  try {
    const { refreshToken } = req.body || {};
    if (refreshToken && typeof refreshToken === 'string') {
      await RefreshToken.updateOne(
        { tokenHash: hashToken(refreshToken), userId: req.user._id, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );
    } else {
      await RefreshToken.updateMany(
        { userId: req.user._id, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );
    }

    req.user.refreshToken = undefined;
    await req.user.save();
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ message: 'Error logging out' });
  }
});

// Logout all devices
router.post('/logout-all', authenticate, async (req, res) => {
  try {
    await RefreshToken.updateMany(
      { userId: req.user._id, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );
    res.json({ message: 'Logged out from all devices successfully' });
  } catch (error) {
    console.error('Logout all error:', error);
    res.status(500).json({ message: 'Error logging out from all devices' });
  }
});

// Change password (requires current password and revokes existing sessions)
router.put('/change-password', authenticate, validateChangePassword, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user._id).select('+password');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (!user.password) {
      return res.status(400).json({
        message: 'This account uses Google sign-in and has no password set. Use password reset to add one.',
      });
    }

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      return res.status(401).json({ message: 'Current password is incorrect' });
    }

    user.password = newPassword;
    user.refreshToken = undefined;
    await user.save();

    await RefreshToken.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );

    res.json({ message: 'Password changed successfully. Please log in again.' });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ message: 'Error changing password' });
  }
});

// Verify email (POST preferred; GET kept until Phase 3 switches strictly away from GET mutation)
const handleVerifyEmail = async (req, res) => {
  try {
    const { token } = req.params;
    const tokenHash = hashToken(token);

    const user = await User.findOne({
      verificationToken: tokenHash,
      verificationTokenExpires: { $gt: new Date() },
    }).select('+verificationToken +verificationTokenExpires');

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired verification token' });
    }

    user.isVerified = true;
    user.verificationToken = undefined;
    user.verificationTokenExpires = undefined;
    await user.save();

    try {
      await sendWelcomeEmail(user.email, user.name, {
        emailNotifications: user.preferences?.emailNotifications !== false,
      });
    } catch (emailError) {
      console.error('Error sending welcome email:', emailError);
    }

    res.json({ message: 'Email verified successfully' });
  } catch (error) {
    console.error('Email verification error:', error);
    res.status(500).json({ message: 'Error verifying email' });
  }
};

router.post('/verify/:token', authLimiter, handleVerifyEmail);
router.get('/verify/:token', (req, res) => {
  res.set('Allow', 'POST');
  return res.status(405).json({
    message: 'Use POST /api/auth/verify/:token to verify your email address.',
  });
});

// Forgot password
router.post('/forgot-password', emailLimiter, validateForgotPassword, async (req, res) => {
  const genericMsg = "If an account with that email exists, we've sent a password reset link.";
  try {
    const email = normalizeEmailForLookup(req.body.email);

    const user = await User.findOne({ email, isActive: true }).select(
      '+resetPasswordToken +resetPasswordExpires'
    );
    if (!user) {
      return res.json({ message: genericMsg });
    }

    const rawResetToken = generateOpaqueToken(32);
    user.resetPasswordToken = hashToken(rawResetToken);
    user.resetPasswordExpires = new Date(Date.now() + RESET_TTL_MS);
    await user.save();

    try {
      await sendPasswordResetEmail(user.email, user.name, rawResetToken);
    } catch (emailError) {
      console.error('Error sending password reset email:', emailError);
    }

    res.json({ message: genericMsg });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ message: 'Error processing request' });
  }
});

// Reset password
router.post('/reset-password/:token', authLimiter, validateResetPassword, async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;

    const user = await User.findOne({
      resetPasswordToken: hashToken(token),
      resetPasswordExpires: { $gt: new Date() },
    }).select('+password +resetPasswordToken +resetPasswordExpires +refreshToken');

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired reset token' });
    }

    user.password = password;
    if (!user.providers.includes('local')) {
      user.providers.push('local');
    }
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    user.refreshToken = undefined;
    await user.save();

    await RefreshToken.updateMany(
      { userId: user._id, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );

    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ message: 'Error resetting password' });
  }
});

// Get current user
router.get('/me', authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).populate('skills');
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.json({ user: user.getAuthProfile() });
  } catch (error) {
    console.error('Get current user error:', error);
    res.status(500).json({ message: 'Error fetching user data' });
  }
});

export default router;