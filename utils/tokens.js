import crypto from 'node:crypto';

export const generateOpaqueToken = (bytes = 32) =>
  crypto.randomBytes(bytes).toString('hex');

export const hashToken = (rawToken) =>
  crypto.createHash('sha256').update(String(rawToken)).digest('hex');

export const parseDurationMs = (duration, fallbackMs) => {
  if (typeof duration !== 'string') return fallbackMs;
  const match = duration.trim().match(/^(\d+)([smhd])$/i);
  if (!match) return fallbackMs;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return value * multipliers[unit];
};
