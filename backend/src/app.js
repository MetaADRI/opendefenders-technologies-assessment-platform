import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { errorHandler } from './lib/http.js';
import { publicRouter } from './routes/public.js';
import { candidateRouter } from './routes/candidate.js';
import { adminRouter } from './routes/admin.js';
import { accountsRouter } from './routes/accounts.js';

export function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  let allowedOrigins = config.frontendOrigin.split(',').map((s) => s.trim()).filter(Boolean);
  if (config.nodeEnv === 'production' && allowedOrigins.includes('*')) allowedOrigins = [];
  app.use(cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) return callback(null, true);
      if (config.nodeEnv !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Origin not allowed'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Attempt-Token', 'X-Candidate-Token'],
    maxAge: 86400,
  }));
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(express.json({ limit: '3mb' }));

  app.use('/api', rateLimit({
    windowMs: 60_000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  }));

  app.use('/api', publicRouter(db));
  app.use('/api', candidateRouter(db));
  app.use('/api', adminRouter(db));
  app.use('/api', accountsRouter(db));

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
