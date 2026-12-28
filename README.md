# SkillSwap Backend API

REST + Socket.IO backend for **SkillSwap**, a peer-to-peer skill exchange platform built with Node.js (ESM), Express 4, MongoDB / Mongoose 9, Socket.IO 4, Passport Google OAuth, Cloudinary, and Nodemailer.

> Full endpoint reference: see [openapi.yaml](./openapi.yaml).

## Requirements

- **Node.js** `>= 20.19.0` (Node 22 recommended)
- **MongoDB** `>= 6` (local or Atlas)
- Optional integrations: Google OAuth credentials, Cloudinary account, SMTP server, TURN server

## Quick Start

```bash
npm install
cp .env.example .env
# Edit .env with your MongoDB URI and distinct >=32-char JWT secrets
npm run dev
```

Or run locally with Docker Compose (API + MongoDB 7 + Mailpit):

```bash
docker compose up --build
```

## Environment Variables

Copy `.env.example` to `.env`. In `NODE_ENV=production`, startup validation enforces:
- `MONGODB_URI`, `JWT_SECRET`, and `JWT_REFRESH_SECRET` must be set
- `JWT_SECRET` and `JWT_REFRESH_SECRET` must be different values and `>= 32` characters

Key optional variables:
- `FRONTEND_URL` / `CORS_ORIGINS` (comma-separated origin allowlist)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- `EMAIL_SERVICE`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM_NAME`
- `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`

## Scripts

```bash
npm start         # Run server
npm run dev       # Run with nodemon
npm test          # Run node:test unit & HTTP integration suite
npm run lint      # Run ESLint
npm run format:check
```

## Architecture

- `server.js` — `createApp()` / `startServer()`, Pino request-ID logging, health probes, centralized error handling, graceful shutdown
- `config/` — `env.js` (startup validation), `database.js` (Mongoose lifecycle + schema-declared indexes), `passport.js` (Google OAuth), `cloudinary.js` (streaming uploads + expiring signed URLs)
- `constants/` — single source of truth for enums and MIME allowlists
- `middleware/` — JWT auth (`type` checks, `isVerified` enforcement, refresh rotation/reuse detection, RBAC `authorize`), tiered rate limiters, `express-validator` schemas
- `models/` — `User`, `Skill`, `SkillExchangeRequest`, `Message`, `Review`, `Notification` (90-day TTL), `Upload`, `OAuthCode`, `RefreshToken`, `Follow`, `Block`, `Report`, `CallLog`
- `routes/` — `auth`, `users`, `skills`, `requests`, `messages`, `reviews`, `notifications`, `upload`, `calls`, `admin`
- `socket/` — `io.js` singleton accessor (no circular imports) and `index.js` authorized chat + WebRTC signaling
- `utils/` — `logger.js`, `errors.js`, `tokens.js`, `sanitize.js`, `emailNormalize.js`, `fileValidation.js`, `ratings.js`, `email.js`

## API Highlights & Breaking Changes From Legacy Code

- **Google OAuth:** Redirects to `${FRONTEND_URL}/login?code=<opaque>` (no JWTs in URLs/logs). Exchange via `POST /api/auth/oauth/exchange`.
- **Email Verification:** Use `POST /api/auth/verify/:token` (`GET` returns `405`).
- **Chat Uploads:** `POST /api/upload/chat-file` requires `requestId` and stores files with `authenticated` delivery + expiring signed download URLs (`GET /api/upload/chat-file/:uploadId/url`).
- **Mutual Completion:** Both participants must call `PUT /api/requests/:requestId/complete` before status becomes `completed` and `exchangeCount` increments.
- **Skill Search Shape:** `GET /api/skills/search` returns populated `userId` (consistent with all other skill endpoints) instead of `user`.
- **Health Probes:** `/api/health/live`, `/api/health/ready` (MongoDB ping), `/api/health`.

## Socket.IO Events

Connect with `auth: { token: '<accessToken>' }` (verified users only).

- **Client → Server:** `join_chat(requestId)`, `leave_chat(requestId)`, `send_message({ requestId, content, messageType, attachment })`, `typing({ requestId })`, `stop_typing({ requestId })`, `call_user({ requestId, callType })`, `answer_call({ callId, accepted })`, `end_call({ callId })`, `webrtc_offer`, `webrtc_answer`, `webrtc_ice_candidate`
- **Server → Client:** `new_message`, `message_updated`, `message_deleted`, `messages_read`, `user_typing`, `user_stop_typing`, `call_initiated`, `incoming_call`, `call_answered`, `call_ended`, `call_failed`, `notification`, `error`

All chat rooms, messages, and WebRTC signaling events enforce exchange-request participant authorization, block checks, and per-socket rate limiting. `callId` values are generated server-side via `crypto.randomUUID()`.

## Testing & CI

GitHub Actions (`.github/workflows/ci.yml`) runs `npm ci`, `npm run lint`, `npm test`, `npm audit --omit=dev --audit-level=high`, and `docker build`.
