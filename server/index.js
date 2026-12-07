import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { authenticate, requireRole, csrfGuard } from './auth.js';
import { errorHandler, AppError } from './errors.js';
import authRoutes from './routes/auth.js';
import attendanceRoutes from './routes/attendance.js';
import adminRoutes from './routes/admin.js';
import setupRoutes from './routes/setup.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp() {
  const app = express();
  const tp = config.trustProxy;
  app.set('trust proxy', tp === 'false' ? false : tp === 'true' ? true : /^\d+$/.test(tp) ? Number(tp) : tp);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:'],
        frameSrc: ['https://www.openstreetmap.org'],
        connectSrc: ["'self'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  app.use(express.json({ limit: '50kb' }));
  app.use(cookieParser());

  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  const api = express.Router();
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use(csrfGuard);
  api.use('/auth', authRoutes);
  api.use('/setup', setupRoutes);
  api.use(authenticate);
  api.use('/', attendanceRoutes);
  api.use('/admin', requireRole('admin', 'super_admin'), adminRoutes);
  api.use((_req, _res) => { throw new AppError(404, 'NOT_FOUND', 'לא נמצא'); });
  app.use('/api', api);

  app.use(express.static(publicDir, { extensions: ['html'], index: 'index.html' }));
  app.use(errorHandler);
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await migrate();
  const app = createApp();
  app.listen(config.port, () => console.log(`נוכחות היישוב פועלת: http://localhost:${config.port}`));
  process.on('SIGTERM', () => pool.end().then(() => process.exit(0)));
}
