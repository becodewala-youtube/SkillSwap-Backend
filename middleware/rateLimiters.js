import rateLimit from 'express-rate-limit';

const jsonHandler = (message) => (req, res) => {
  res.status(429).json({ message });
};

export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Too many requests from this IP, please try again later.'),
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Too many authentication attempts. Please try again later.'),
});

export const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Too many email requests. Please wait before trying again.'),
});

export const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonHandler('Too many file uploads. Please try again later.'),
});

/**
 * Simple per-socket sliding-window rate limiter for Socket.IO events.
 */
export const createSocketRateLimiter = ({ maxEvents = 30, windowMs = 10_000 } = {}) => {
  const buckets = new Map();

  return {
    allow(key) {
      const now = Date.now();
      const cutoff = now - windowMs;
      const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);
      if (timestamps.length >= maxEvents) {
        buckets.set(key, timestamps);
        return false;
      }
      timestamps.push(now);
      buckets.set(key, timestamps);
      return true;
    },
    clear(key) {
      buckets.delete(key);
    },
  };
};
