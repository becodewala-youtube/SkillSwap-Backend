import express from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import passport from 'passport';
import User from '../models/User.js';
import OAuthCode from '../models/OAuthCode.js';
import {
  authenticate,
  authenticateAllowUnverified,
  validateRefreshToken,
} from '../middleware/auth.js';
import { validateRegister, validateLogin } from '../middleware/validation.js';
import {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
} from '../utils/email.js';
import { normalizeEmailForLookup } from '../utils/emailNormalize.js';
import { getFrontendUrl, isProduction } from '../config/env.js';
import { isGoogleOAuthConfigured } from '../config/passport.js';

const router = express.Router();

const OAUTH_STATE_COOKIE = 'oauth_state';
const OAUTH_CODE_TTL_MS = 60_000;

const hashOpaqueCode = (raw) =>
  crypto.createHash('sha256').update(raw).digest('hex');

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

const generateTokens = (userId) => {
  const accessToken = jwt.sign(
    { userId, type: 'access' },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRE || '15m' }
  );

  const refreshToken = jwt.sign(
    { userId, type: 'refresh' },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRE || '7d' }
  );

  return { accessToken, refreshToken };
};

// Register
router.post('/register', validateRegister, async (req, res) => {
  try {
    const { name, password } = req.body;
    const email = normalizeEmailForLookup(req.body.email);

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: 'User already exists with this email' });
    }

    const verificationToken = crypto.randomBytes(32).toString('hex');

    const user = new User({
      name,
      email,
      password,
      providers: ['local'],
      verificationToken,
    });

    await user.save();

    try {
      await sendVerificationEmail(user.email, user.name, verificationToken);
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
    console.error('Registration error:', error);
    res.status(500).json({ message: 'Error registering user' });
  }
});

// Login
router.post('/login', validateLogin, async (req, res) => {
  try {
    const email = normalizeEmailForLookup(req.body.email);
    const { password } = req.body;

    const user = await User.findOne({ email }).select('+password +refreshToken');
    if (!user || !user.isActive) {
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

    const { accessToken, refreshToken } = generateTokens(user._id);

    user.refreshToken = refreshToken;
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

// Google OAuth Step 1: Redirect to Google with CSRF state cookie
router.get('/google', (req, res, next) => {
  if (!isGoogleOAuthConfigured()) {
    return res.status(503).json({ message: 'Google OAuth is not configured on this server.' });
  }

  const state = crypto.randomBytes(24).toString('hex');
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

// Google OAuth Step 2: Validate state and redirect with short-lived one-time code (no JWTs in URL/logs)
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
        const isFirstVerification = !user.isVerified;
        if (isFirstVerification) {
          user.isVerified = true;
          await user.save();
          try {
            await sendWelcomeEmail(user.email, user.name);
          } catch (emailError) {
            console.error('Error sending welcome email:', emailError);
          }
        }

        const rawCode = crypto.randomBytes(32).toString('hex');
        await OAuthCode.create({
          codeHash: hashOpaqueCode(rawCode),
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
router.post('/oauth/exchange', async (req, res) => {
  try {
    const { code } = req.body || {};
    if (!code || typeof code !== 'string') {
      return res.status(400).json({ message: 'Valid OAuth exchange code is required' });
    }

    const oauthCode = await OAuthCode.findOneAndDelete({
      codeHash: hashOpaqueCode(code),
      expiresAt: { $gt: new Date() },
    });

    if (!oauthCode) {
      return res.status(401).json({ message: 'Invalid or expired OAuth code' });
    }

    const user = await User.findById(oauthCode.userId).select('+refreshToken');
    if (!user || !user.isActive || !user.isVerified) {
      return res.status(401).json({ message: 'Account not available' });
    }

    const { accessToken, refreshToken } = generateTokens(user._id);
    user.refreshToken = refreshToken;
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

// Refresh token
router.post('/refresh', validateRefreshToken, async (req, res) => {
  try {
    const { accessToken, refreshToken } = generateTokens(req.user._id);
    req.user.refreshToken = refreshToken;
    await req.user.save();

    res.json({ accessToken, refreshToken });
  } catch (error) {
    console.error('Token refresh error:', error);
    res.status(500).json({ message: 'Error refreshing token' });
  }
});

// Logout (also works for unverified tokens)
router.post('/logout', authenticateAllowUnverified, async (req, res) => {
  try {
    req.user.refreshToken = undefined;
    await req.user.save();
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ message: 'Error logging out' });
  }
});

// Verify email
router.get('/verify/:token', async (req, res) => {
  try {
    const { token } = req.params;

    const user = await User.findOne({ verificationToken: token }).select('+verificationToken');
    if (!user) {
      return res.status(400).json({ message: 'Invalid verification token' });
    }

    user.isVerified = true;
    user.verificationToken = undefined;
    await user.save();

    try {
      await sendWelcomeEmail(user.email, user.name);
    } catch (emailError) {
      console.error('Error sending welcome email:', emailError);
    }

    res.json({ message: 'Email verified successfully' });
  } catch (error) {
    console.error('Email verification error:', error);
    res.status(500).json({ message: 'Error verifying email' });
  }
});

// Forgot password
router.post('/forgot-password', async (req, res) => {
  try {
    const email = normalizeEmailForLookup(req.body?.email);

    const user = await User.findOne({ email }).select('+resetPasswordToken +resetPasswordExpires');
    if (!user) {
      return res.json({ message: "If an account with that email exists, we've sent a password reset link." });
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    user.resetPasswordToken = resetToken;
    user.resetPasswordExpires = Date.now() + 3600000; // 1 hour
    await user.save();

    try {
      await sendPasswordResetEmail(user.email, user.name, resetToken);
    } catch (emailError) {
      console.error('Error sending password reset email:', emailError);
    }

    res.json({ message: "If an account with that email exists, we've sent a password reset link." });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ message: 'Error processing request' });
  }
});

// Reset password
router.post('/reset-password/:token', async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;

    const user = await User.findOne({
      resetPasswordToken: token,
      resetPasswordExpires: { $gt: Date.now() },
    }).select('+password +resetPasswordToken +resetPasswordExpires +refreshToken');

    if (!user) {
      return res.status(400).json({ message: 'Invalid or expired reset token' });
    }

    user.password = password;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    user.refreshToken = undefined;
    await user.save();

    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ message: 'Error resetting password' });
  }
});

// Get current user (safe allowlisted auth profile, no tokens/googleId)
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