import { createServer } from './server.js';

const env = process.env;
if (env.NODE_ENV === 'production') {
  const required = ['JWT_SECRET', 'DATABASE_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'];
  const missing = required.filter(k => !env[k]);
  if (missing.length) throw new Error(`Missing required production env vars: ${missing.join(', ')}`);
}

let db, redis, sub;
if (env.DATABASE_URL) {
  db = new (await import('pg')).default.Pool({ connectionString: env.DATABASE_URL });
  await db.query('SELECT 1');
} else {
  db = new (await import('@electric-sql/pglite')).PGlite('./data');
  await db.query('SELECT 1');
}

if (env.REDIS_URL) {
  const R = (await import('ioredis')).default;
  redis = new R(env.REDIS_URL);
  sub = new R(env.REDIS_URL);
  redis.on('error', e => console.error('Redis error:', e.message));
  sub.on('error', e => console.error('Redis sub error:', e.message));
  await Promise.all([redis.ping(), sub.ping()]);
}

const vapid = env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
  ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT }
  : undefined;

const { server, close } = await createServer({
  db, redis, sub,
  secret: env.JWT_SECRET || 'dev-only-secret',
  admin: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD },
  vapid
});

server.listen(env.PORT || 3000, () => console.log('Krikbuzz Live on :' + (env.PORT || 3000)));

let stopping = false;
async function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  console.log(`Received ${sig}, shutting down...`);
  try { await close({ closeDb: true }); process.exit(0); }
  catch (e) { console.error('Shutdown error:', e); process.exit(1); }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
