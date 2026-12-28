/**
 * Normalize email consistently with express-validator's default normalizeEmail()
 * settings so register, login, forgot-password, and Google OAuth resolve to the
 * same account key (including Gmail dot/plus addressing).
 */
export const normalizeEmailForLookup = (email) => {
  if (typeof email !== 'string') return '';
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex === -1) return trimmed;

  let local = trimmed.slice(0, atIndex);
  let domain = trimmed.slice(atIndex + 1);

  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    domain = 'gmail.com';
    const plusIndex = local.indexOf('+');
    if (plusIndex !== -1) {
      local = local.slice(0, plusIndex);
    }
    local = local.replace(/\./g, '');
  }

  return `${local}@${domain}`;
};
