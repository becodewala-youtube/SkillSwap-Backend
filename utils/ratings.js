import mongoose from 'mongoose';
import Review from '../models/Review.js';
import User from '../models/User.js';
import Skill from '../models/Skill.js';

/**
 * Run a callback inside a MongoDB transaction when supported (replica set / Atlas).
 * Falls back to direct execution on standalone local instances.
 */
export const runWithOptionalTransaction = async (work) => {
  let session = null;
  try {
    session = await mongoose.startSession();
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    const msg = String(err?.message || '');
    const isStandaloneError =
      err?.code === 20 ||
      msg.includes('Transaction numbers are only allowed on a replica set') ||
      msg.includes('does not support retryable writes');

    if (isStandaloneError) {
      return work(null);
    }
    throw err;
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};

/**
 * Recompute exact average and count from the Review collection to eliminate
 * floating-point drift, division-by-zero NaN, and lost-update races.
 */
export const recomputeUserAndSkillRatings = async (userId, skillId, session = null) => {
  const userObjId = new mongoose.Types.ObjectId(String(userId));
  const skillObjId = new mongoose.Types.ObjectId(String(skillId));

  const userAgg = Review.aggregate([
    { $match: { reviewedUserId: userObjId } },
    { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]);
  const skillAgg = Review.aggregate([
    { $match: { skillId: skillObjId } },
    { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]);

  if (session) {
    userAgg.session(session);
    skillAgg.session(session);
  }

  const [userStats, skillStats] = await Promise.all([userAgg, skillAgg]);
  const userRating = userStats[0]
    ? { average: Math.round(userStats[0].average * 100) / 100, count: userStats[0].count }
    : { average: 0, count: 0 };
  const skillRating = skillStats[0]
    ? { average: Math.round(skillStats[0].average * 100) / 100, count: skillStats[0].count }
    : { average: 0, count: 0 };

  const opts = session ? { session } : {};
  await Promise.all([
    User.updateOne({ _id: userObjId }, { $set: { rating: userRating } }, opts),
    Skill.updateOne({ _id: skillObjId }, { $set: { rating: skillRating } }, opts),
  ]);

  return { userRating, skillRating };
};
