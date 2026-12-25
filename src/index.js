import { createServer } from './server.js';
const env = process.env;
if (env.NODE_ENV === 'production' && (!env.JWT_SECRET || !env.DATABASE_URL)) throw new Error('Set JWT_SECRET and DATABASE_URL');
let db, redis, sub;
if (env.DATABASE_URL) db = new (await import('pg')).default.Pool({ connectionString: env.DATABASE_URL });
else db = new (await import('@electric-sql/pglite')).PGlite('./data');
if (env.REDIS_URL) { const R = (await import('ioredis')).default; redis = new R(env.REDIS_URL); sub = new R(env.REDIS_URL); }
const vapid = env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
  ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT }
  : undefined;
const { server } = await createServer({ db, redis, sub, secret: env.JWT_SECRET || 'dev-only-secret',
  admin: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD }, vapid });
server.listen(env.PORT || 3000, () => console.log('Krikbuzz Live on :' + (env.PORT || 3000)));
