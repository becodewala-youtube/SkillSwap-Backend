import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import { createServer } from 'http';
import passport from './config/passport.js';
import { validateEnv, getAllowedOrigins } from './config/env.js';
import connectDB from './config/database.js';
import { initSocket } from './socket/index.js';
import { globalLimiter } from './middleware/rateLimiters.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import skillRoutes from './routes/skills.js';
import requestRoutes from './routes/requests.js';
import messageRoutes from './routes/messages.js';
import reviewRoutes from './routes/reviews.js';
import notificationRoutes from './routes/notifications.js';
import uploadRoutes from './routes/upload.js';

const { warnings } = validateEnv();
for (const warning of warnings) {
  console.warn(`[env] ${warning}`);
}

const allowedOrigins = getAllowedOrigins();

const app = express();
const server = createServer(app);

// Trust first reverse proxy hop (Render / load balancer) for accurate client IPs in rate limiting
app.set('trust proxy', 1);

// Connect to MongoDB
connectDB();

// Initialize Passport
app.use(passport.initialize());

// Security middleware
app.use(helmet());
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));

// Global rate limiting (JSON responses)
app.use('/api/', globalLimiter);

// Tighter body limits for JSON API endpoints (file uploads use multipart)
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/skills', skillRoutes);
app.use('/api/requests', requestRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/upload', uploadRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', message: 'SkillSwap API is running' });
});

// Initialize Socket.io
initSocket(server, allowedOrigins);

// Centralized error handling middleware
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ message: err.message, code: err.code });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Invalid JSON payload' });
  }
  if (err?.name === 'CastError') {
    return res.status(400).json({ message: `Invalid ${err.path || 'identifier'}` });
  }
  if (err?.name === 'ValidationError') {
    return res.status(400).json({ message: err.message });
  }
  if (err?.code === 11000) {
    return res.status(409).json({ message: 'Resource already exists' });
  }
  if (err?.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
    return res.status(err.statusCode).json({ message: err.message });
  }
  console.error(err?.stack || err);
  res.status(500).json({
    message: 'Something went wrong!',
    error: process.env.NODE_ENV === 'development' ? err.message : undefined,
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});