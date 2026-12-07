const env = process.env;
const isProd = env.NODE_ENV === 'production';

if (isProd && (!env.JWT_SECRET || env.JWT_SECRET.length < 32)) {
  throw new Error('JWT_SECRET (32+ chars) is required in production');
}

export const config = {
  isProd,
  port: Number(env.PORT) || 3000,
  databaseUrl: env.DATABASE_URL || 'postgres://nochechut:devpass@localhost:5432/nochechut',
  dbSsl: env.DATABASE_SSL === 'true',
  jwtSecret: env.JWT_SECRET || 'dev-only-secret-change-me-dev-only-secret',
  trustProxy: env.TRUST_PROXY ?? (isProd ? '1' : 'false'),
  sessionHours: Number(env.SESSION_HOURS) || 12,
  cookieName: 'nh_session',
};
