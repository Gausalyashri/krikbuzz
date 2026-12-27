import { createServer } from './server.js';

const env = process.env;
if (env.NODE_ENV === 'production') {
  const required = ['JWT_SECRET', 'DATABASE_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'];
  const missing = required.filter(k => !env[k]);
  if (missing.length) throw new Error(`Missing required production env vars: ${missing.join(', ')}`);
  if (env.JWT_SECRET === 'dev-only-secret' || env.JWT_SECRET.length < 16) {
    throw new Error('JWT_SECRET must be a strong secret (at least 16 characters) in production');
  }
}

let db, redis, sub, closeServer;
try {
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

  const app = await createServer({
    db, redis, sub,
    secret: env.JWT_SECRET || 'dev-only-secret',
    admin: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD },
    vapid
  });
  closeServer = app.close;

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid PORT');
  }
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, () => {
      app.server.off('error', reject);
      resolve();
    });
  });
  app.server.on('error', e => console.error('HTTP server error:', e.message));
  console.log('Krikbuzz Live on :' + port);
} catch (e) {
  console.error('Startup failed:', e.message);
  if (closeServer) {
    await closeServer({ closeDb: true }).catch(() => {});
  } else {
    await Promise.allSettled([sub?.quit?.(), redis?.quit?.()]);
    await (db?.end?.() || db?.close?.())?.catch?.(() => {});
  }
  process.exit(1);
}

let stopping = false;
async function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  console.log(`Received ${sig}, shutting down...`);
  try { await closeServer({ closeDb: true }); process.exit(0); }
  catch (e) { console.error('Shutdown error:', e); process.exit(1); }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
