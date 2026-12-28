import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'http-test-access-secret-at-least-32-chars';
process.env.JWT_REFRESH_SECRET = 'http-test-refresh-secret-at-least-32-chars';

const { createApp } = await import('../server.js');
const app = createApp({ allowedOrigins: ['http://localhost:5173'] });

test('Health probes and X-Request-Id header behave correctly when DB is disconnected', async () => {
  const live = await request(app).get('/api/health/live');
  assert.equal(live.status, 200);
  assert.equal(live.body.status, 'OK');
  assert.ok(live.headers['x-request-id']);

  const ready = await request(app).get('/api/health/ready');
  assert.equal(ready.status, 503);
  assert.equal(ready.body.status, 'NOT_READY');

  const summary = await request(app).get('/api/health');
  assert.equal(summary.status, 503);
  assert.equal(summary.body.status, 'DEGRADED');
});

test('Unknown routes return 404 JSON and malformed JSON returns 400', async () => {
  const missing = await request(app).get('/api/does-not-exist');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.message, 'Route not found');

  const badJson = await request(app)
    .post('/api/auth/login')
    .set('Content-Type', 'application/json')
    .send('{"email":');
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.message, 'Invalid JSON payload');
});

test('GET /api/auth/verify/:token returns 405 Method Not Allowed', async () => {
  const res = await request(app).get('/api/auth/verify/some-token');
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'POST');
});

test('Auth validation rejects weak, oversized, and malformed inputs with 400', async () => {
  const weak = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Alice', email: 'alice@example.com', password: 'weak' });
  assert.equal(weak.status, 400);

  const tooLong = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Alice', email: 'alice@example.com', password: `A1a${'x'.repeat(80)}` });
  assert.equal(tooLong.status, 400);

  const forgot = await request(app).post('/api/auth/forgot-password').send({ email: 'not-email' });
  assert.equal(forgot.status, 400);

  const resetEmpty = await request(app).post('/api/auth/reset-password/faketoken').send({});
  assert.equal(resetEmpty.status, 400);
});

test('Param and query validators reject invalid IDs, categories, limits, and non-string skills with 400', async () => {
  const checks = [
    '/api/users/not-an-id',
    '/api/skills/not-an-id',
    '/api/reviews/not-an-id',
    '/api/reviews/user/not-an-id',
    '/api/reviews/skill/not-an-id',
    '/api/skills/category/nonexistent',
    '/api/skills/popular/trending?limit=0',
    '/api/skills/popular/trending?limit=500',
    '/api/users?skills=a&skills=b',
    '/api/users?skills=not-an-object-id',
  ];

  for (const url of checks) {
    const res = await request(app).get(url);
    assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}`);
  }
});

test('Protected endpoints reject unauthenticated requests with 401', async () => {
  const protectedCalls = [
    request(app).get('/api/auth/me'),
    request(app).get('/api/calls/ice-servers'),
    request(app).get('/api/calls/history'),
    request(app).get('/api/admin/reports'),
    request(app).get('/api/users/me/export'),
    request(app).get('/api/users/me/blocked'),
    request(app).delete('/api/users/me'),
    request(app).post('/api/users/507f1f77bcf86cd799439011/follow'),
    request(app).post('/api/users/507f1f77bcf86cd799439011/block'),
    request(app).post('/api/users/507f1f77bcf86cd799439011/report').send({ reason: 'spam' }),
    request(app).get('/api/requests/sent?status[$ne]=pending'),
  ];

  for (const reqPromise of protectedCalls) {
    const res = await reqPromise;
    assert.equal(res.status, 401);
  }
});
