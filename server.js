import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import pinoHttp from 'pino-http';
import mongoose from 'mongoose';
import { createServer } from 'http';
import passport from './config/passport.js';
import { validateEnv, getAllowedOrigins } from './config/env.js';
import connectDB, { disconnectDB, isDatabaseReady } from './config/database.js';
import { initSocket } from './socket/index.js';
import { globalLimiter } from './middleware/rateLimiters.js';
import { logger } from './utils/logger.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import skillRoutes from './routes/skills.js';
import requestRoutes from './routes/requests.js';
import messageRoutes from './routes/messages.js';
import reviewRoutes from './routes/reviews.js';
import notificationRoutes from './routes/notifications.js';
import uploadRoutes from './routes/upload.js';
import callRoutes from './routes/calls.js';
import adminRoutes from './routes/admin.js';

export const createApp = ({ allowedOrigins = getAllowedOrigins() } = {}) => {
  const app = express();

  app.set('trust proxy', 1);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && incoming.trim() ? incoming.trim() : crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      autoLogging: {
        ignore: (req) => req.url === '/api/health/live',
      },
    })
  );

  app.use(passport.initialize());
  app.use(helmet());
  app.use(cors({ origin: allowedOrigins, credentials: true }));
  app.use('/api/', globalLimiter);
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/skills', skillRoutes);
  app.use('/api/requests', requestRoutes);
  app.use('/api/messages', messageRoutes);
  app.use('/api/reviews', reviewRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/upload', uploadRoutes);
  app.use('/api/calls', callRoutes);
  app.use('/api/admin', adminRoutes);

  // Liveness, readiness, and summary health checks
  app.get('/api/health/live', (req, res) => {
    res.json({ status: 'OK', uptime: process.uptime() });
  });

  app.get('/api/health/ready', async (req, res) => {
    if (!isDatabaseReady()) {
      return res.status(503).json({ status: 'NOT_READY', database: 'disconnected' });
    }
    try {
      await mongoose.connection.db.admin().ping();
      return res.json({ status: 'READY', database: 'connected' });
    } catch (err) {
      logger.error({ err }, 'Readiness ping failed');
      return res.status(503).json({ status: 'NOT_READY', database: 'error' });
    }
  });

  app.get('/api/health', (req, res) => {
    const dbReady = isDatabaseReady();
    res.status(dbReady ? 200 : 503).json({
      status: dbReady ? 'OK' : 'DEGRADED',
      database: dbReady ? 'connected' : 'disconnected',
      message: 'SkillSwap API',
    });
  });

  // 404 handler
  app.use('*', (req, res) => {
    res.status(404).json({ message: 'Route not found' });
  });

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
      return res.status(err.statusCode).json({
        message: err.message,
        ...(err.code ? { code: err.code } : {}),
      });
    }
    logger.error({ err, reqId: req.id }, 'Unhandled server error');
    return res.status(500).json({
      message: 'Something went wrong!',
      error: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  });

  return app;
};

export const startServer = async () => {
  const { warnings } = validateEnv();
  for (const warning of warnings) {
    logger.warn(warning);
  }

  const allowedOrigins = getAllowedOrigins();
  const app = createApp({ allowedOrigins });
  const server = createServer(app);
  const { io, sweepInterval } = initSocket(server, allowedOrigins);

  await connectDB();

  const PORT = process.env.PORT || 5000;
  await new Promise((resolve) => server.listen(PORT, resolve));
  logger.info({ port: PORT }, 'SkillSwap server listening');

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');
    clearInterval(sweepInterval);

    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
    await disconnectDB();
    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Unhandled promise rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    process.exit(1);
  });

  return { app, server, io };
};

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  startServer().catch((err) => {
    logger.fatal({ err }, 'Failed to start server');
    process.exit(1);
  });
}