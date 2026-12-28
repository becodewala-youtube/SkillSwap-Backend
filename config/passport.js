import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import User from '../models/User.js';
import { getGoogleCallbackUrl } from './env.js';
import { normalizeEmailForLookup } from '../utils/emailNormalize.js';

export const isGoogleOAuthConfigured = () =>
  Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());

if (isGoogleOAuthConfigured()) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: getGoogleCallbackUrl(),
      },
      async (accessToken, refreshToken, profile, done) => {
        try {
          const primaryEmail = profile?.emails?.[0];
          const rawEmail = primaryEmail?.value;
          const isEmailVerified = primaryEmail?.verified === true;

          if (!rawEmail || !isEmailVerified) {
            return done(null, false, { message: 'Google account must provide a verified email.' });
          }

          const email = normalizeEmailForLookup(rawEmail);
          const googleAvatar = profile?.photos?.[0]?.value || '';

          // 1. Existing user already linked to this Google ID
          let user = await User.findOne({ googleId: profile.id }).select('+password +refreshToken');
          if (user) {
            if (!user.isActive) {
              return done(null, false, { message: 'Account is deactivated.' });
            }
            return done(null, user);
          }

          // 2. Existing user with matching normalized email
          user = await User.findOne({ email }).select('+password +refreshToken');
          if (user) {
            if (!user.isActive) {
              return done(null, false, { message: 'Account is deactivated.' });
            }

            if (!user.isVerified) {
              // Prevent pre-account takeover: clear attacker-set password & tokens
              user.password = undefined;
              user.refreshToken = undefined;
              user.verificationToken = undefined;
              user.resetPasswordToken = undefined;
              user.resetPasswordExpires = undefined;
              user.providers = ['google'];
              user.isVerified = true;
            } else if (!user.providers.includes('google')) {
              user.providers.push('google');
            }

            user.googleId = profile.id;
            user.avatar = user.avatar || googleAvatar;
            await user.save();
            return done(null, user);
          }

          // 3. Create new Google user with schema-valid fields
          user = new User({
            googleId: profile.id,
            name: (profile.displayName || email.split('@')[0]).trim().slice(0, 100),
            email,
            avatar: googleAvatar,
            isVerified: true,
            providers: ['google'],
          });

          await user.save();
          return done(null, user);
        } catch (error) {
          return done(error, null);
        }
      }
    )
  );
}

export default passport;