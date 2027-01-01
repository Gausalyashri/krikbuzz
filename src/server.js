import express from 'express';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { WebSocketServer } from 'ws';
import * as webpush from 'web-push';
import * as game from './game.js';
import * as ai from './ai.js';

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,hash TEXT NOT NULL,role TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS balls(match_id TEXT,seq INT,game INT,innings INT,over_no INT,data JSONB NOT NULL,PRIMARY KEY(match_id,seq))',
  'CREATE INDEX IF NOT EXISTS balls_innings ON balls(match_id,game,innings,seq)',
  'CREATE TABLE IF NOT EXISTS predictions(match_id TEXT,game INT,innings INT,over_no INT,user_id INT,bucket INT,points INT,PRIMARY KEY(match_id,game,innings,over_no,user_id))',
  'CREATE TABLE IF NOT EXISTS chat(id SERIAL PRIMARY KEY,match_id TEXT,name TEXT,text TEXT,at BIGINT)',
  'CREATE TABLE IF NOT EXISTS push_subscriptions(endpoint TEXT PRIMARY KEY,keys JSONB NOT NULL,created_at BIGINT)'];
const M = 'demo', BUCKETS = ['0-5', '6-10', '11+'];
const fail = (status, msg) => Object.assign(new Error(msg), { status });

export async function createServer({ db, redis, sub, secret, tickMs = 2500, admin, vapid }) {
  for (const s of SCHEMA) await db.query(s);
  const vapidKeys = vapid?.publicKey && vapid?.privateKey ? vapid : webpush.generateVAPIDKeys();
  webpush.setVapidDetails(vapid?.subject || 'mailto:admin@krikbuzz.live', vapidKeys.publicKey, vapidKeys.privateKey);
  const rows = async (q, p, conn = db) => (await conn.query(q, p)).rows;
  const ensureScores = async (list, conn = db) => {
    if (!list.length || list.every(b => b.score)) return list;
    const byGame = new Map();
    for (const b of list) {
      let g = byGame.get(b.game);
      if (!g) { g = { 1: [], 2: [] }; byGame.set(b.game, g); }
      (g[b.innings] || []).push(b);
    }
    const q = 'SELECT data FROM balls WHERE match_id=$1 AND game=$2 AND innings=$3 ORDER BY seq';
    for (const [gameNo, inns] of byGame) {
      const need1 = inns[1].some(b => !b.score);
      const need2 = inns[2].some(b => !b.score);
      let full1 = null;
      let target = null;
      if (need1 || need2) {
        const first1 = inns[1][0];
        if (first1 && first1.over === 1 && first1.ball === 1 && !first1.extra) {
          full1 = inns[1];
        } else {
          full1 = (await rows(q, [M, gameNo, 1], conn)).map(r => r.data);
        }
        if (full1.length) {
          const scoreBySeq1 = new Map();
          const acc1 = [];
          for (const b of full1) {
            acc1.push(b);
            const sc = b.score || game.card(acc1, 1, null);
            scoreBySeq1.set(b.seq, sc);
            b.score = sc;
          }
          for (const b of inns[1]) if (!b.score) b.score = scoreBySeq1.get(b.seq);
          target = full1[full1.length - 1].score.runs + 1;
        }
      }
      if (need2) {
        const first2 = inns[2][0];
        const full2 = (first2 && first2.over === 1 && first2.ball === 1 && !first2.extra)
          ? inns[2]
          : (await rows(q, [M, gameNo, 2], conn)).map(r => r.data);
        const scoreBySeq2 = new Map();
        const acc2 = [];
        for (const b of full2) {
          acc2.push(b);
          const sc = b.score || game.card(acc2, 2, target);
          scoreBySeq2.set(b.seq, sc);
          b.score = sc;
        }
        for (const b of inns[2]) if (!b.score) b.score = scoreBySeq2.get(b.seq);
      }
    }
    return list;
  };
  const last = async (conn = db) => {
    const d = (await rows('SELECT data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [M], conn))[0]?.data;
    if (!d || d.score) return d;
    await ensureScores([d], conn);
    return d;
  };
  async function tx(fn) {
    const client = typeof db.connect === 'function' ? await db.connect() : db;
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      if (client !== db && typeof client.release === 'function') client.release();
    }
  }
  if (admin?.email && admin?.password) {
    const adminEmail = admin.email.toLowerCase();
    const [existing] = await rows('SELECT id,role FROM users WHERE email=$1', [adminEmail]);
    if (existing && existing.role !== 'admin') {
      console.warn('Skipping admin bootstrap: email belongs to an existing non-admin user');
    } else if (!existing) {
      await db.query(
        "INSERT INTO users(email,name,hash,role) VALUES($1,'Admin',$2,'admin') ON CONFLICT(email) DO NOTHING",
        [adminEmail, await bcrypt.hash(admin.password, 10)]
      );
    }
  }
  // In-memory write-through hot cache to minimize Postgres network transfer.
  let cachedLast = null;
  let cachedLastSeq = 0;
  let curGame = 0, curInn = 0, innBalls = [];
  let firstInnGame = 0, firstInnCard = null;
  let gameFirstSeq = 0, gameFirstSeqFor = 0;
  let recentBalls = []; // last 300 balls in ascending seq order
  let recentChat = null; // last 30 chat messages in ascending order
  let cachedBoard = null, cachedBoardAt = 0;
  let cachedSubs = null;

  const trackBall = b => {
    if (!b || !Number.isInteger(b.seq)) return;
    if (b.seq <= cachedLastSeq) return;
    cachedLast = b;
    cachedLastSeq = b.seq;
    if (b.game !== gameFirstSeqFor) { gameFirstSeqFor = b.game; gameFirstSeq = b.seq; }
    if (b.game !== curGame || b.innings !== curInn) { curGame = b.game; curInn = b.innings; innBalls = [b]; }
    else innBalls.push(b);
    if (b.innings === 1) { firstInnGame = b.game; firstInnCard = b.score; }
    recentBalls.push(b);
    if (recentBalls.length > 300) recentBalls.shift();
  };
  const patchCache = (seq, extra) => {
    const b = recentBalls.find(x => x.seq === seq);
    if (b) Object.assign(b, extra);
    if (cachedLast?.seq === seq) Object.assign(cachedLast, extra);
  };
  const loadRecentChat = async () => {
    if (recentChat !== null) return recentChat;
    const chat = await rows('SELECT name,text FROM chat WHERE match_id=$1 ORDER BY id DESC LIMIT 30', [M]);
    recentChat = chat.reverse();
    return recentChat;
  };
  const hydrateFromDb = async (conn = db) => {
    const [latestMeta] = await rows('SELECT seq FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [M], conn);
    if (!latestMeta) {
      cachedLast = null; cachedLastSeq = 0; curGame = 0; curInn = 0; innBalls = [];
      firstInnGame = 0; firstInnCard = null; gameFirstSeq = 0; gameFirstSeqFor = 0; recentBalls = [];
      return null;
    }
    const dbSeq = latestMeta.seq;
    if (dbSeq === cachedLastSeq && cachedLast) return cachedLast;
    if (!recentBalls.length || recentBalls[recentBalls.length - 1].seq < dbSeq - 300) {
      recentBalls = (await rows('SELECT data FROM (SELECT seq,data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 300) t ORDER BY seq ASC', [M], conn)).map(r => r.data);
    } else {
      const after = (await rows('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq LIMIT 300', [M, recentBalls[recentBalls.length - 1].seq], conn)).map(r => r.data);
      for (const b of after) recentBalls.push(b);
      if (recentBalls.length > 300) recentBalls = recentBalls.slice(-300);
    }
    const latestRaw = recentBalls[recentBalls.length - 1];
    if (!latestRaw) return null;
    await ensureScores(recentBalls, conn);
    const latest = recentBalls[recentBalls.length - 1];
    const windowTruncated = recentBalls.length === 300;
    const q = 'SELECT data FROM balls WHERE match_id=$1 AND game=$2 AND innings=$3 ORDER BY seq';
    const hasFullGame = !windowTruncated || recentBalls[0].game < latest.game;
    const hasFullInn = hasFullGame || (recentBalls[0].game === latest.game && recentBalls[0].innings < latest.innings);
    if (hasFullInn) {
      innBalls = recentBalls.filter(b => b.game === latest.game && b.innings === latest.innings);
    } else {
      innBalls = await ensureScores((await rows(q, [M, latest.game, latest.innings], conn)).map(r => r.data), conn);
    }
    curGame = latest.game; curInn = latest.innings;
    if (latest.innings === 1) {
      firstInnGame = latest.game;
      firstInnCard = latest.score;
    } else if (firstInnGame !== latest.game || !firstInnCard) {
      const r1 = hasFullGame
        ? recentBalls.filter(b => b.game === latest.game && b.innings === 1)
        : await ensureScores((await rows(q, [M, latest.game, 1], conn)).map(r => r.data), conn);
      firstInnGame = latest.game;
      firstInnCard = r1.length ? game.card(r1, 1) : null;
    }
    if (hasFullGame) {
      const firstOfGame = recentBalls.find(b => b.game === latest.game);
      gameFirstSeqFor = latest.game;
      gameFirstSeq = firstOfGame?.seq || latest.seq;
    } else {
      const [s] = await rows('SELECT min(seq) AS first FROM balls WHERE match_id=$1 AND game=$2', [M, latest.game], conn);
      gameFirstSeqFor = latest.game;
      gameFirstSeq = s?.first || latest.seq;
    }
    cachedLast = latest;
    cachedLastSeq = latest.seq;
    return cachedLast;
  };
  await hydrateFromDb();

  const since = async (seq, skipCache = false) => {
    const s = Math.max(0, Number(seq) || 0);
    if (!skipCache && recentBalls.length && (s === 0 || (s >= recentBalls[0].seq - 1 && s <= cachedLastSeq))) {
      return s === 0 ? recentBalls : recentBalls.filter(b => b.seq > s);
    }
    if (s === 0) return ensureScores((await rows('SELECT data FROM (SELECT seq,data FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 300) t ORDER BY seq ASC', [M])).map(r => r.data));
    return ensureScores((await rows('SELECT data FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq LIMIT 300', [M, s])).map(r => r.data));
  };

  // Sliding-window rate limit, shared through Redis when present.
  const mem = new Map();
  async function limit(key, max, ms) {
    const now = Date.now();
    if (redis) {
      let res;
      try {
        res = await redis.multi().zremrangebyscore(key, 0, now - ms).zadd(key, now, randomUUID()).zcard(key).pexpire(key, ms).exec();
      } catch (e) {
        console.error('Redis rate-limit error:', e.message);
        throw fail(503, 'Service temporarily unavailable');
      }
      if (!Array.isArray(res) || res.some(r => r && r[0])) {
        throw fail(503, 'Service temporarily unavailable');
      }
      if (res[2][1] > max) throw fail(429, 'Too many requests, wait a few seconds');
    } else {
      if (mem.size > 1000) for (const [k, v] of mem) if (!v.length || v[v.length - 1] <= now - 60000) mem.delete(k);
      const a = (mem.get(key) || []).filter(t => t > now - ms);
      mem.set(key, a.concat(now).slice(-max - 1));
      if (a.length >= max) throw fail(429, 'Too many requests, wait a few seconds');
    }
  }

  redis?.on?.('error', e => console.error('Redis error:', e.message));
  sub?.on?.('error', e => console.error('Redis sub error:', e.message));

  const app = express(), server = http.createServer(app), wss = new WebSocketServer({ server, path: '/ws' });
  let lastDeliveredSeq = cachedLastSeq;
  const deliver = raw => {
    const m = JSON.parse(raw);
    if (m.type === 'ball' && Number.isInteger(m.seq)) {
      lastDeliveredSeq = Math.max(lastDeliveredSeq, m.seq);
      trackBall(m);
    } else if (m.type === 'commentary' && Number.isInteger(m.seq)) {
      patchCache(m.seq, { commentary: m.text });
    } else if (m.type === 'summary' && Number.isInteger(m.seq)) {
      patchCache(m.seq, { summary: m });
    } else if (m.type === 'leaderboard') {
      cachedBoard = null;
    } else if (m.type === 'chat' && recentChat !== null) {
      recentChat.push({ name: m.name, text: m.text });
      if (recentChat.length > 30) recentChat.shift();
    }
    for (const ws of wss.clients) {
      if (ws.readyState !== 1 || ws.matchId !== M) continue;
      if (ws.bufferedAmount > 1e6) ws.terminate(); // slow client reconnects and replays
      else if (ws.queue) {
        if (ws.queue.length >= 500) { ws.queue = null; ws.close(1013, 'slow replay'); }
        else ws.queue.push(m);
      } else ws.send(raw);
    }
  };
  if (sub) {
    let subInitialized = false;
    await sub.subscribe('live');
    subInitialized = true;
    sub.on('message', (_, raw) => deliver(raw));
    sub.on('ready', async () => {
      if (!subInitialized || stopped) return;
      try {
        for (const b of await since(lastDeliveredSeq, true)) deliver(JSON.stringify(b));
      } catch (e) { console.error('Redis reconnect catch-up error:', e.message); }
    });
  }
  const publish = async m => {
    const raw = JSON.stringify(m);
    if (!redis) return deliver(raw);
    try {
      await redis.publish('live', raw);
    } catch (e) {
      console.error('Redis publish failed, falling back to local delivery:', e.message);
      deliver(raw);
    }
  };

  wss.on('connection', async (ws, req) => {
    const u = new URL(req.url, 'http://x');
    if (u.searchParams.get('matchId') !== M) return ws.close(1008, 'unknown match');
    if (u.searchParams.has('token')) return ws.close(1008, 'token not allowed in URL');
    const rawSince = u.searchParams.get('since');
    if (rawSince !== null && rawSince !== '' && (!/^\d+$/.test(rawSince) || !Number.isSafeInteger(Number(rawSince)))) {
      return ws.close(1008, 'invalid since cursor');
    }
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (token) {
      try { ws.user = jwt.verify(token, secret); }
      catch { return ws.close(1008, 'invalid token'); }
    }
    ws.matchId = M;
    ws.alive = true; ws.on('pong', () => ws.alive = true); ws.on('error', () => {});
    ws.queue = []; // hold live messages while history is read, so nothing falls in the gap
    try {
      let seen = rawSince ? Number(rawSince) : 0;
      if (seen === 0) {
        const batch = await since(0);
        for (const b of batch) {
          if (ws.readyState !== 1) return;
          ws.send(JSON.stringify(b)); seen = b.seq;
        }
      } else {
        while (ws.readyState === 1) {
          const batch = await since(seen);
          if (!batch.length) break;
          for (const b of batch) {
            if (ws.readyState !== 1) return;
            if (ws.bufferedAmount > 1e6) return ws.terminate();
            ws.send(JSON.stringify(b)); seen = b.seq;
          }
          if (batch.length < 300) break;
        }
      }
      for (const m of ws.queue || []) {
        if (ws.readyState !== 1) return;
        if (m.type !== 'ball' || m.seq > seen) ws.send(JSON.stringify(m));
      }
      ws.queue = null;
    } catch { ws.close(1011); }
  });
  const beat = setInterval(() => wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); }), 30000);

  async function patch(seq, extra) {
    patchCache(seq, extra);
    await db.query('UPDATE balls SET data=data || $3::jsonb WHERE match_id=$1 AND seq=$2', [M, seq, JSON.stringify(extra)]);
  }
  let stopped = false;
  async function bowl() {
    if (stopped) return null;
    const { b, settle } = await tx(async c => {
      await c.query('SELECT pg_advisory_xact_lock(1001)');
      const [latestMeta] = await rows('SELECT seq FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [M], c);
      const dbSeq = latestMeta?.seq || 0;
      const prev = dbSeq === cachedLastSeq ? cachedLast : await hydrateFromDb(c);
      let g = prev?.game || 1, inn = prev?.innings || 1;
      if (prev?.score.done) { if (inn === 1) inn = 2; else { g++; inn = 1; } }
      const balls = (g === curGame && inn === curInn) ? innBalls : [];
      const target = inn === 2 ? (firstInnGame === g && firstInnCard ? firstInnCard.runs + 1 : game.card((await rows('SELECT data FROM balls WHERE match_id=$1 AND game=$2 AND innings=1 ORDER BY seq', [M, g], c)).map(r => r.data), 1).runs + 1) : null;
      const ball = { type: 'ball', seq: (prev?.seq || 0) + 1, game: g, innings: inn, ...game.nextBall(balls, inn, Math.random, target), at: Date.now() };
      const all = [...balls, ball];
      ball.score = game.card(all, inn, target);
      const isSettle = ball.score.done || (!ball.extra && ball.score.legal % 6 === 0);
      const { score: _omitScore, ...dbBall } = ball;
      await c.query('INSERT INTO balls VALUES($1,$2,$3,$4,$5,$6)', [M, ball.seq, g, inn, ball.over, JSON.stringify(dbBall)]);
      if (isSettle) {
        const actual = game.bucketOf(all.filter(x => x.over === ball.over).reduce((n, x) => n + x.runs, 0));
        await c.query('UPDATE predictions SET points=CASE WHEN bucket=$5 THEN 10 WHEN abs(bucket-$5)=1 THEN 3 ELSE 0 END WHERE match_id=$1 AND game=$2 AND innings=$3 AND over_no=$4 AND points IS NULL', [M, g, inn, ball.over, actual]);
      }
      return { b: ball, settle: isSettle };
    });
    trackBall(b);
    if (settle) cachedBoard = null;
    await publish(b);
    if (settle) await publish({ type: 'leaderboard' });
    // AI & Web Push run after the ball is already out, so they can never delay the feed.
    ai.commentary(b).then(async text => { await patch(b.seq, { commentary: text }); await publish({ type: 'commentary', seq: b.seq, text }); }).catch(console.error);
    if (b.wicket) sendWicketPush(b).catch(console.error);
    if (b.score.done) ai.summary(b.score).then(async s => {
      const payload = { ...s, seq: b.seq, game: b.game, innings: b.innings };
      await patch(b.seq, { summary: payload });
      await publish({ type: 'summary', ...payload });
    }).catch(console.error);
    return b;
  }
  async function sendWicketPush(b) {
    if (cachedSubs === null) cachedSubs = await rows('SELECT endpoint,keys FROM push_subscriptions');
    if (!cachedSubs.length) return;
    const payload = JSON.stringify({ title: 'Wicket!', body: `${b.batter} is out! ${b.score.team} ${b.score.runs}/${b.score.wickets} (${b.score.overs} ov)` });
    await Promise.allSettled(cachedSubs.map(s => webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload).catch(async err => {
      if (err.statusCode === 404 || err.statusCode === 410) {
        await db.query('DELETE FROM push_subscriptions WHERE endpoint=$1', [s.endpoint]);
        cachedSubs = cachedSubs.filter(x => x.endpoint !== s.endpoint);
      }
    })));
  }
  let chain = Promise.resolve();
  const me = randomUUID();
  const RENEW_LOCK = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end";
  const RELEASE_LOCK = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";
  async function leader() { // only one instance may run the simulator
    if (!redis) return true;
    if (await redis.set('sim:lock', me, 'PX', 8000, 'NX')) return true;
    return (await redis.eval(RENEW_LOCK, 1, 'sim:lock', me, 8000)) === 1;
  }
  const step = () => (chain = chain.catch(() => {}).then(async () => {
    if (stopped) return null;
    if (!redis) return bowl();
    const ok = await redis.set('sim:step', me, 'PX', 10000, 'NX');
    if (!ok) throw fail(409, 'Simulation step already in progress');
    const keepalive = setInterval(() => {
      redis.eval(RENEW_LOCK, 1, 'sim:step', me, 10000).catch(() => {});
    }, 3000);
    try { return await bowl(); }
    finally {
      clearInterval(keepalive);
      await redis.eval(RELEASE_LOCK, 1, 'sim:step', me).catch(() => {});
    }
  }));
  let busy = false;
  const timer = tickMs && setInterval(async () => {
    if (busy || stopped) return; busy = true;
    try { if (await leader()) await step(); } catch (e) { if (e.status !== 409) console.error('Simulator tick error:', e.message); } finally { busy = false; }
  }, tickMs);

  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(express.json({ limit: '8kb' }), (req, _res, next) => { if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) req.body = {}; next(); }, express.static(fileURLToPath(new URL('../public', import.meta.url))));
  const h = fn => (req, res, next) => fn(req, res).then(out => out !== undefined && res.json(out)).catch(next);
  const auth = role => (req, res, next) => {
    try { req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), secret); }
    catch { return res.status(401).json({ error: 'Log in first' }); }
    if (role && req.user.role !== role) return res.status(403).json({ error: 'Admins only' });
    next();
  };
  const session = u => ({ token: jwt.sign({ id: u.id, name: u.name, role: u.role }, secret, { expiresIn: '7d' }),
    user: { id: u.id, email: u.email, name: u.name, role: u.role } });
  const str = (v, min, max, name) => {
    if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw fail(400, `Enter a ${name} of ${min} to ${max} characters`);
    return v.trim();
  };

  app.get('/api/health', async (_req, res) => {
    try { await db.query('SELECT 1'); res.json({ status: 'ok' }); }
    catch { res.status(503).json({ status: 'error' }); }
  });
  app.get('/api/push/public-key', (_, res) => res.json({ publicKey: vapidKeys.publicKey }));
  const b64url = v => typeof v === 'string' && /^[A-Za-z0-9\-_]+=*$/.test(v) && v.length >= 16 && v.length <= 200;
  app.post('/api/push/subscribe', auth(), h(async (req, res) => {
    await limit('push:' + req.user.id, 10, 60000);
    const { endpoint, keys } = req.body || {};
    let parsed;
    try { parsed = new URL(endpoint); } catch { throw fail(400, 'Invalid push subscription'); }
    if (parsed.protocol !== 'https:' || !b64url(keys?.p256dh) || !b64url(keys?.auth)) {
      throw fail(400, 'Invalid push subscription');
    }
    await db.query('INSERT INTO push_subscriptions(endpoint,keys,created_at) VALUES($1,$2,$3) ON CONFLICT(endpoint) DO UPDATE SET keys=$2,created_at=$3', [endpoint, JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth }), Date.now()]);
    cachedSubs = null;
    res.status(201); return { ok: true };
  }));
  app.post('/api/auth/signup', h(async (req, res) => {
    await limit('auth:' + req.ip, 20, 60000);
    const email = str(req.body.email, 5, 100, 'email').toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Enter a valid email');
    const hash = await bcrypt.hash(str(req.body.password, 6, 72, 'password'), 10);
    const [u] = await rows("INSERT INTO users(email,name,hash,role) VALUES($1,$2,$3,'fan') ON CONFLICT DO NOTHING RETURNING id,email,name,role", [email, str(req.body.name, 1, 30, 'name'), hash]);
    if (!u) throw fail(409, 'That email already has an account');
    res.status(201); return session(u);
  }));
  app.post('/api/auth/login', h(async req => {
    await limit('auth:' + req.ip, 20, 60000);
    const email = str(req.body.email, 5, 100, 'email').toLowerCase();
    const password = str(req.body.password, 1, 72, 'password');
    const [u] = await rows('SELECT id,email,name,hash,role FROM users WHERE email=$1', [email]);
    if (!u || !await bcrypt.compare(password, u.hash)) throw fail(401, 'Wrong email or password');
    return session(u);
  }));
  const info = { id: M, title: 'India vs Australia', series: 'T20 demo final', status: 'live' };
  app.get('/api/matches', (_, res) => res.json({ matches: [info] }));
  app.param('id', (req, res, next, id) => id === M ? next() : res.status(404).json({ error: 'Match not found' }));
  app.get('/api/matches/:id', h(async () => {
    const b = cachedLast;
    const chat = await loadRecentChat();
    return { match: info, since: Math.max((gameFirstSeq || 1) - 1, 0), open: game.openOver(b), chat };
  }));
  app.get('/api/matches/:id/balls', h(async req => ({ balls: await since(Math.max(0, Number(req.query.since) || 0)) })));
  app.post('/api/matches/:id/predictions', auth(), h(async (req, res) => {
    const { innings, over, bucket } = req.body, i = BUCKETS.indexOf(bucket);
    if (i < 0) throw fail(400, 'Bucket must be 0-5, 6-10 or 11+');
    await tx(async c => {
      await c.query('SELECT pg_advisory_xact_lock(1001)');
      const [latestMeta] = await rows('SELECT seq FROM balls WHERE match_id=$1 ORDER BY seq DESC LIMIT 1', [M], c);
      const dbSeq = latestMeta?.seq || 0;
      const latestBall = dbSeq === cachedLastSeq ? cachedLast : await last(c);
      const open = game.openOver(latestBall);
      if (!open) throw fail(409, 'Final over in progress. Next innings opens when it finishes.');
      if (innings !== open.innings || over !== open.over) throw fail(409, `Locked. Open now: innings ${open.innings}, over ${open.over}`);
      const out = await rows('INSERT INTO predictions(match_id,game,innings,over_no,user_id,bucket) SELECT $1,$2::int,$3::int,$4::int,$5::int,$6::int WHERE NOT EXISTS (SELECT 1 FROM balls WHERE match_id=$1 AND game=$2::int AND innings=$3::int AND over_no=$4::int) ON CONFLICT DO NOTHING RETURNING user_id', [M, open.game, innings, over, req.user.id, i], c);
      if (!out.length) throw fail(409, 'Already predicted, or the over has started');
    });
    res.status(201); return { innings, over, bucket };
  }));
  app.get('/api/matches/:id/leaderboard', h(async () => {
    if (cachedBoard && (!redis || Date.now() - cachedBoardAt < 15000)) return { leaderboard: cachedBoard };
    const leaderboard = await rows('SELECT u.id AS "userId",u.name,COALESCE(sum(p.points),0)::int AS points,COALESCE(sum(CASE WHEN p.points=10 THEN 1 ELSE 0 END),0)::int AS correct FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id=$1 GROUP BY u.id,u.name ORDER BY points DESC,correct DESC,u.name LIMIT 20', [M]);
    cachedBoard = leaderboard;
    cachedBoardAt = Date.now();
    return { leaderboard };
  }));
  app.post('/api/matches/:id/chat', auth(), h(async (req, res) => {
    const text = str(req.body.text, 1, 200, 'message');
    await limit('chat:' + req.user.id, 5, 10000);
    if (await ai.abusive(text)) throw fail(422, 'Message blocked: it breaks the chat rules');
    const msg = { name: req.user.name, text };
    await db.query('INSERT INTO chat(match_id,name,text,at) VALUES($1,$2,$3,$4)', [M, msg.name, text, Date.now()]);
    publish({ type: 'chat', ...msg });
    res.status(201); return msg;
  }));
  app.post('/api/matches/:id/ask', auth(), h(async req => {
    await limit('ask:' + req.user.id, 10, 60000);
    const b = cachedLast;
    const first = (b && b.innings === 2 && firstInnGame === b.game) ? firstInnCard : null;
    return { answer: await ai.ask(str(req.body.question, 2, 200, 'question'), b?.score, { lastBall: b, firstInnings: first }) };
  }));
  app.post('/api/matches/:id/simulate', auth('admin'), h(async () => ({ ball: await step() })));
  app.use((e, _req, res, _next) => {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong' });
  });
  return { server, step, close: async ({ closeDb = false } = {}) => {
    stopped = true;
    clearInterval(timer); clearInterval(beat);
    if (redis) await redis.eval(RELEASE_LOCK, 1, 'sim:lock', me).catch(() => {});
    wss.clients.forEach(w => w.terminate());
    await new Promise(r => wss.close(r));
    await chain.catch(() => {});
    await new Promise(r => server.close(r));
    await Promise.allSettled([sub?.quit?.(), redis?.quit?.()]);
    if (closeDb) try { await (db.end?.() || db.close?.()); } catch (e) { console.error('DB close error:', e.message); }
  } };
}
