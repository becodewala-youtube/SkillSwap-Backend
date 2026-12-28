import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { validateEnv, getAllowedOrigins, getGoogleCallbackUrl } from '../config/env.js';
import { normalizeEmailForLookup } from '../utils/emailNormalize.js';
import { hasValidFileSignature } from '../utils/fileValidation.js';
import { escapeRegex, escapeHtml, isSafeHttpUrl } from '../utils/sanitize.js';
import { generateOpaqueToken, hashToken, parseDurationMs } from '../utils/tokens.js';
import { createSocketRateLimiter } from '../middleware/rateLimiters.js';
import { authenticate, validateRefreshToken } from '../middleware/auth.js';
import User from '../models/User.js';
import Notification from '../models/Notification.js';
import SkillExchangeRequest from '../models/SkillExchangeRequest.js';
import Message from '../models/Message.js';
import Skill from '../models/Skill.js';

const createMockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

test('normalizeEmailForLookup normalizes case, Gmail dots, and +tags', () => {
  assert.equal(normalizeEmailForLookup('J.Doe+spam@Gmail.com '), 'jdoe@gmail.com');
  assert.equal(normalizeEmailForLookup('Alice.Smith@googlemail.com'), 'alicesmith@gmail.com');
  assert.equal(normalizeEmailForLookup('Bob.Jones+tag@Example.com'), 'bob.jones+tag@example.com');
});

test('hasValidFileSignature validates real magic bytes and rejects spoofed content', () => {
  assert.equal(hasValidFileSignature(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'), true);
  assert.equal(
    hasValidFileSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), 'image/png'),
    true
  );
  assert.equal(hasValidFileSignature(Buffer.from('GIF89a...'), 'image/gif'), true);
  assert.equal(hasValidFileSignature(Buffer.from('RIFF\x00\x00\x00\x00WEBP'), 'image/webp'), true);
  assert.equal(hasValidFileSignature(Buffer.from('%PDF-1.7'), 'application/pdf'), true);
  assert.equal(hasValidFileSignature(Buffer.from('hello world\n'), 'text/plain'), true);
  assert.equal(hasValidFileSignature(Buffer.from('<script>alert(1)</script>'), 'image/png'), false);
  assert.equal(hasValidFileSignature(Buffer.from([0x00, 0x01, 0x02]), 'text/plain'), false);
});

test('escapeRegex escapes all regex metacharacters', () => {
  const input = 'c++ (a.b)*?[1]{2}^$\\|';
  const escaped = escapeRegex(input);
  const re = new RegExp(escaped);
  assert.equal(re.test(input), true);
  assert.equal(re.test('c   ab'), false);
});

test('escapeHtml neutralizes HTML injection vectors', () => {
  assert.equal(
    escapeHtml(`<a href="x" onclick='y'>&`),
    '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;'
  );
});

test('isSafeHttpUrl allows only http/https protocols', () => {
  assert.equal(isSafeHttpUrl('https://meet.google.com/abc-defg-hij'), true);
  assert.equal(isSafeHttpUrl('http://localhost:5173/room'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeHttpUrl('not-a-url'), false);
});

test('token utilities produce opaque tokens, SHA-256 hashes, and durations', () => {
  const t1 = generateOpaqueToken(32);
  const t2 = generateOpaqueToken(32);
  assert.equal(t1.length, 64);
  assert.notEqual(t1, t2);
  assert.equal(hashToken(t1).length, 64);
  assert.equal(hashToken(t1), hashToken(t1));
  assert.equal(parseDurationMs('15m', 0), 900_000);
  assert.equal(parseDurationMs('7d', 0), 604_800_000);
  assert.equal(parseDurationMs('invalid', 1234), 1234);
});

test('validateEnv enforces distinct and sufficiently long production secrets', () => {
  const prev = { ...process.env };
  try {
    process.env.MONGODB_URI = 'mongodb://localhost/test';
    process.env.JWT_SECRET = 'same-secret-value-same-secret-value';
    process.env.JWT_REFRESH_SECRET = 'same-secret-value-same-secret-value';
    assert.throws(() => validateEnv({ strict: true }), /must be different/);

    process.env.JWT_REFRESH_SECRET = 'short';
    assert.throws(() => validateEnv({ strict: true }), /at least 32 characters/);

    process.env.JWT_REFRESH_SECRET = 'different-secret-value-at-least-32-chars';
    assert.equal(validateEnv({ strict: true }).valid, true);

    process.env.CORS_ORIGINS = 'https://a.example, https://b.example';
    assert.deepEqual(getAllowedOrigins(), ['https://a.example', 'https://b.example']);

    process.env.GOOGLE_CALLBACK_URL = 'https://api.example/api/auth/google/callback';
    assert.equal(getGoogleCallbackUrl(), 'https://api.example/api/auth/google/callback');
  } finally {
    process.env = prev;
  }
});

test('createSocketRateLimiter enforces sliding window and clears entries', () => {
  const limiter = createSocketRateLimiter({ maxEvents: 2, windowMs: 1000 });
  assert.equal(limiter.allow('sock-1'), true);
  assert.equal(limiter.allow('sock-1'), true);
  assert.equal(limiter.allow('sock-1'), false);
  limiter.clear('sock-1');
  assert.equal(limiter.allow('sock-1'), true);
});

test('authenticate and validateRefreshToken reject wrong JWT token types', async () => {
  const prevAccess = process.env.JWT_SECRET;
  const prevRefresh = process.env.JWT_REFRESH_SECRET;
  process.env.JWT_SECRET = 'unit-test-shared-secret-value-32chars!';
  process.env.JWT_REFRESH_SECRET = 'unit-test-shared-secret-value-32chars!';

  try {
    const refreshTokenSignedWithAccess = jwt.sign(
      { userId: '507f1f77bcf86cd799439011', type: 'refresh' },
      process.env.JWT_SECRET
    );
    const req1 = { header: (name) => (name === 'Authorization' ? `Bearer ${refreshTokenSignedWithAccess}` : undefined) };
    const res1 = createMockRes();
    let nextCalled1 = false;
    await authenticate(req1, res1, () => {
      nextCalled1 = true;
    });
    assert.equal(nextCalled1, false);
    assert.equal(res1.statusCode, 401);

    const accessTokenSignedWithRefresh = jwt.sign(
      { userId: '507f1f77bcf86cd799439011', type: 'access' },
      process.env.JWT_REFRESH_SECRET
    );
    const req2 = { body: { refreshToken: accessTokenSignedWithRefresh } };
    const res2 = createMockRes();
    let nextCalled2 = false;
    await validateRefreshToken(req2, res2, () => {
      nextCalled2 = true;
    });
    assert.equal(nextCalled2, false);
    assert.equal(res2.statusCode, 401);
  } finally {
    process.env.JWT_SECRET = prevAccess;
    process.env.JWT_REFRESH_SECRET = prevRefresh;
  }
});

test('Schema invariants: profile allowlists, enums, pairKey symmetry, attachment default, and indexes', () => {
  const user = new User({
    name: 'Test User',
    email: 'test@example.com',
    password: 'Password1',
    googleId: 'gid-123',
    verificationToken: 'vhash',
    resetPasswordToken: 'rhash',
    refreshToken: 'rtok',
  });

  const pub = user.getPublicProfile();
  assert.equal('email' in pub, false);
  assert.equal('password' in pub, false);
  assert.equal('googleId' in pub, false);
  assert.equal('preferences' in pub, false);
  assert.equal('lastLogin' in pub, false);

  const self = user.getAuthProfile();
  assert.equal(self.email, 'test@example.com');
  assert.equal('password' in self, false);
  assert.equal('googleId' in self, false);
  assert.equal('resetPasswordToken' in self, false);
  assert.equal('verificationToken' in self, false);

  const enumValues = Notification.schema.path('type').enumValues;
  assert.equal(enumValues.includes('request_cancelled'), true);
  assert.equal(enumValues.includes('new_follower'), true);

  const k1 = SkillExchangeRequest.buildPairKey('userB', 'userA', 'skill2', 'skill1');
  const k2 = SkillExchangeRequest.buildPairKey('userA', 'userB', 'skill1', 'skill2');
  assert.equal(k1, k2);

  const msg = new Message({
    senderId: '507f1f77bcf86cd799439011',
    receiverId: '507f1f77bcf86cd799439012',
    requestId: '507f1f77bcf86cd799439013',
    content: 'Hello',
  });
  assert.equal(msg.attachment, null);

  const skillHasTextIdx = Skill.schema
    .indexes()
    .some(([spec]) => spec.title === 'text' && spec.description === 'text' && spec.tags === 'text');
  assert.equal(skillHasTextIdx, true);

  const notifHasTtl = Notification.schema
    .indexes()
    .some(([spec, opts]) => spec.createdAt === 1 && opts?.expireAfterSeconds === 90 * 24 * 60 * 60);
  assert.equal(notifHasTtl, true);
});

test('validateRequestStatusQuery rejects NoSQL operator objects like ?status[$ne]=pending', async () => {
  const { validateRequestStatusQuery } = await import('../middleware/validation.js');
  const req = { query: { status: { $ne: 'pending' } } };
  const res = createMockRes();
  let nextCalled = false;
  for (const mw of validateRequestStatusQuery) {
    await new Promise((resolve) => {
      mw(req, res, () => {
        nextCalled = true;
        resolve();
      });
      if (res.body !== null) resolve();
    });
    if (res.body !== null) break;
  }
  assert.equal(nextCalled && res.statusCode === 200, false);
  assert.equal(res.statusCode, 400);
});
