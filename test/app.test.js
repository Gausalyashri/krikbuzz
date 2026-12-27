import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import WebSocket from 'ws';
import { createServer } from '../src/server.js';
import { card, nextBall, points, openOver, TEAMS } from '../src/game.js';
import { grounded, groundedBall, summary, ask, abusive, commentary } from '../src/ai.js';
import jwt from 'jsonwebtoken';

const waitFor = (cond, timeoutMs = 3000, msg = 'timed out') => new Promise((resolve, reject) => {
  const start = Date.now();
  const id = setInterval(() => {
    if (cond()) { clearInterval(id); resolve(); }
    else if (Date.now() - start > timeoutMs) { clearInterval(id); reject(new Error(msg)); }
  }, 15);
});

test('wides add runs but are not legal balls', () => {
  const c = card([{ runs: 1, bat: 0, extra: 'wd', bowler: 'x' }, { runs: 4, bat: 4, bowler: 'x' }], 1);
  assert.deepEqual([c.runs, c.overs], [5, '0.1']);
  assert.deepEqual([points(1, 1), points(0, 1), points(0, 2)], [10, 3, 0]);
});

test('AI grounding, summary, and ask context', async () => {
  assert.equal(grounded('India scored 120/3 in 15.2 overs.', '120/3 in 15.2 overs'), true);
  assert.equal(grounded('India scored 125/3 in 15.2 overs.', '120/3 in 15.2 overs'), false);
  const first = card([{ runs: 6, bat: 6, bowler: 'L. Carter' }, { runs: 0, bat: 0, wicket: true, bowler: 'L. Carter' }], 1);
  const sum = await summary(first);
  assert.equal(sum.highlights.length, 3);
  const second = card([{ runs: 4, bat: 4, bowler: 'K. Verma' }], 2, 7);
  assert.match(await ask('What was the first innings score?', second, { firstInnings: first }), /India are 6\/1/);
  assert.match(await ask('What happened on the last ball?', second, { lastBall: { over: 1, ball: 1, bat: 4, runs: 4, batter: 'L. Carter', bowler: 'K. Verma' } }), /Ball 1\.1:/);
});

const withAllowLLM = async fn => {
  const origFetch = global.fetch, origKey = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = 'test-key';
  global.fetch = async (url, opts) => {
    if (String(url).includes('127.0.0.1') || String(url).includes('localhost')) return origFetch(url, opts);
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'ALLOW' } }] }) };
  };
  try { return await fn(); }
  finally {
    global.fetch = origFetch;
    if (origKey === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = origKey;
  }
};

test('contract', async () => {
  const app = await createServer({ db: new PGlite(), secret: 's', tickMs: 0, admin: { email: 'a@x.in', password: 'secret123' } });
  await new Promise(r => app.server.listen(0, r));
  const base = `127.0.0.1:${app.server.address().port}`;
  const home = await fetch(`http://${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Krikbuzz Live/);
  const call = async (path, body, token) => {
    const r = await fetch(`http://${base}/api${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) } });
    return [r.status, await r.json()];
  };
  assert.deepEqual((await call('/health'))[1], { status: 'ok' });
  assert.equal((await call('/matches'))[1].matches[0].id, 'demo');
  assert.equal((await call('/matches/nope'))[0], 404);
  const fan = (await call('/auth/signup', { email: 'f@x.in', password: 'secret123', name: 'Fan' }))[1].token;
  const boss = (await call('/auth/login', { email: 'a@x.in', password: 'secret123' }))[1].token;
  assert.equal((await call('/matches/demo/simulate', {}, fan))[0], 403);
  const guess = { innings: 1, over: 1, bucket: '6-10' };
  assert.equal((await call('/matches/demo/predictions', guess, fan))[0], 201);
  assert.equal((await call('/matches/demo/predictions', guess, fan))[0], 409);
  for (let i = 0; i < 9; i++) assert.equal((await call('/matches/demo/simulate', {}, boss))[0], 200);
  assert.equal((await call('/matches/demo/predictions', guess, fan))[0], 409);
  assert.equal((await call('/matches/demo/leaderboard'))[1].leaderboard.length, 1);
  assert.equal((await call('/matches/demo/balls?since=4'))[1].balls[0].seq, 5);
  const seqs = [];
  const ws = new WebSocket(`ws://${base}/ws?matchId=demo&since=2`);
  ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') seqs.push(m.seq); });
  await new Promise(r => ws.on('open', r));
  await app.step();
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(seqs, [3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal((await call('/matches/demo/chat', { text: 'you idiot' }, fan))[0], 422);
  await withAllowLLM(async () => {
    for (let i = 0; i < 4; i++) assert.equal((await call('/matches/demo/chat', { text: 'go India' }, fan))[0], 201);
  });
  assert.equal((await call('/matches/demo/chat', { text: 'again' }, fan))[0], 429);
  assert.match((await call('/matches/demo/ask', { question: 'Who is the top scorer?' }, fan))[1].answer, /top scorer with \d+/);
  assert.match((await call('/matches/demo/ask', { question: 'Will it rain?' }, fan))[1].answer, /can’t answer/);
  const pk = await call('/push/public-key');
  assert.equal(pk[0], 200);
  assert.ok(pk[1].publicKey.length > 20);
  assert.equal((await call('/push/subscribe', { endpoint: 'https://push.example/sub/1', keys: { p256dh: 'k'.repeat(24), auth: 'a'.repeat(24) } }))[0], 401);
  assert.equal((await call('/push/subscribe', { endpoint: 'invalid' }, fan))[0], 400);
  assert.equal((await call('/push/subscribe', { endpoint: 'http://push.example/sub/1', keys: { p256dh: 'k'.repeat(24), auth: 'a'.repeat(24) } }, fan))[0], 400);
  assert.equal((await call('/push/subscribe', { endpoint: 'https://push.example/sub/1', keys: { p256dh: 'k'.repeat(24), auth: 'a'.repeat(24) } }, fan))[0], 201);
  ws.close(); await app.close();
});

test('20th over extras, AI outcome grounding, and offline moderation', async () => {
  const balls119 = Array.from({ length: 119 }, () => ({ runs: 1, bat: 1, bowler: 'x' }));
  balls119.push({ runs: 1, bat: 0, extra: 'wd', bowler: 'x' });
  const c = card(balls119, 1);
  assert.deepEqual([c.legal, c.overs, c.done], [119, '19.5', false]);
  assert.equal(openOver({ game: 1, innings: 1, over: 20, score: c }), null);
  assert.equal(openOver({ game: 1, innings: 2, over: 20, score: { done: false } }), null);
  assert.deepEqual(openOver({ game: 1, innings: 2, over: 20, score: { done: true } }), { game: 2, innings: 1, over: 1 });
  assert.equal(grounded('K. Verma hits a six!', 'Dot ball. L. Carter keeps K. Verma quiet.'), false);
  assert.equal(await abusive('f u c k you'), true);
  assert.equal(await abusive('kill yourself'), true);
});

test('concurrent predictions, multi-client WS reconnect replay, and chat rate limit', async () => {
  const app = await createServer({ db: new PGlite(), secret: 's', tickMs: 0, admin: { email: 'a@x.in', password: 'secret123' } });
  await new Promise(r => app.server.listen(0, r));
  const base = `127.0.0.1:${app.server.address().port}`;
  const call = async (path, body, token) => {
    const r = await fetch(`http://${base}/api${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) } });
    return [r.status, await r.json()];
  };
  const fan = (await call('/auth/signup', { email: 'c@x.in', password: 'secret123', name: 'FanC' }))[1].token;
  const r2 = await Promise.all([
    call('/matches/demo/predictions', { innings: 1, over: 1, bucket: '0-5' }, fan),
    call('/matches/demo/predictions', { innings: 1, over: 1, bucket: '6-10' }, fan)
  ]);
  assert.deepEqual(r2.map(x => x[0]).sort(), [201, 409]);

  await withAllowLLM(async () => {
    for (let i = 0; i < 5; i++) assert.equal((await call('/matches/demo/chat', { text: 'nice shot' }, fan))[0], 201);
  });
  assert.equal((await call('/matches/demo/chat', { text: 'sixth' }, fan))[0], 429);

  await app.step(); await app.step();
  const s1 = [], s2 = [];
  const w1 = new WebSocket(`ws://${base}/ws?matchId=demo&since=0`);
  const w2 = new WebSocket(`ws://${base}/ws?matchId=demo&since=1`);
  w1.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') s1.push(m.seq); });
  w2.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') s2.push(m.seq); });
  await Promise.all([new Promise(r => w1.on('open', r)), new Promise(r => w2.on('open', r))]);
  w2.close();
  await app.step(); await app.step();
  const w2r = new WebSocket(`ws://${base}/ws?matchId=demo&since=2`);
  const s2r = [];
  w2r.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') s2r.push(m.seq); });
  await new Promise(r => w2r.on('open', r));
  await app.step();
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(s1, [1, 2, 3, 4, 5]);
  assert.deepEqual(s2r, [3, 4, 5]);
  w1.close(); w2r.close(); await app.close();
});

test('game engine: strike rotation, bowler max 4 overs, invalid data, and match transitions', () => {
  // Odd/even runs + wide + end-of-over strike rotation
  const seq = [
    { runs: 1, bat: 1, extra: null, wicket: false, bowler: 'W. Frost' }, // K. Verma -> S. Nair
    { runs: 2, bat: 2, extra: null, wicket: false, bowler: 'W. Frost' }, // S. Nair stays
    { runs: 1, bat: 0, extra: 'wd', wicket: false, bowler: 'W. Frost' }, // wide, no strike change, not legal
    { runs: 1, bat: 0, extra: 'nb', wicket: false, bowler: 'W. Frost' }, // no-ball, not legal, not ball faced
    { runs: 2, bat: 0, extra: 'wd', wicket: false, bowler: 'W. Frost' }, // wide + 1 run -> rotates to K. Verma
    { runs: 0, bat: 0, extra: null, wicket: true, bowler: 'W. Frost' }, // K. Verma out (bowler wicket), A. Rao enters
    { runs: 0, bat: 0, extra: null, wicket: true, dismissal: 'run_out', bowler: 'W. Frost' }, // A. Rao run out (not bowler wicket)
  ];
  const c = card(seq, 1);
  assert.equal(c.runs, 7);
  assert.equal(c.wickets, 2);
  assert.equal(c.bowlers['W. Frost'].w, 1);
  assert.equal(c.overs, '0.4');
  assert.equal(c.batters['K. Verma'].b, 2); // 1st legal ball + dismissal ball; no-ball not counted
  assert.equal(c.batters['S. Nair'].b, 1); // no-ball and wides did not count as balls faced
  assert.equal(c.batters['K. Verma'].out, true);
  assert.equal(c.batters['A. Rao'].out, true);

  // Reject malformed deliveries and invalid innings
  assert.throws(() => card([null], 1), /Invalid delivery/);
  assert.throws(() => card([{ runs: 1, bat: 4 }], 1), /Invalid runs/);
  assert.throws(() => card([{ runs: 1, bat: 0, extra: 'bye' }], 1), /Invalid extra/);
  assert.throws(() => card([], 3), /Innings must be 1 or 2/);

  // Second innings stops immediately when target is reached
  const chaseBalls = [
    { runs: 6, bat: 6, extra: null, wicket: false, bowler: 'K. Verma' },
    { runs: 4, bat: 4, extra: null, wicket: false, bowler: 'K. Verma' },
  ];
  const chased = card(chaseBalls, 2, 5);
  assert.equal(chased.runs, 6);
  assert.equal(chased.done, true);
  assert.throws(() => nextBall(chaseBalls, 2, () => 0.5, 5), /complete/);

  // Full 20-over innings with no wickets: every bowler bowls at most 4 overs
  const balls = [];
  for (let i = 0; i < 120; i++) balls.push(nextBall(balls, 1, () => 0.5));
  const full = card(balls, 1);
  assert.equal(full.done, true);
  assert.equal(full.overs, '20.0');
  for (const [name, stats] of Object.entries(full.bowlers)) {
    assert.ok(TEAMS.Australia.includes(name));
    assert.equal(stats.b, 24);
  }
  assert.throws(() => nextBall(balls, 1, () => 0.5), /complete/);

  // Empty stats handled safely
  const empty = card([], 1);
  assert.deepEqual([empty.runs, empty.wickets, empty.overs, empty.rr, empty.done], [0, 0, '0.0', 0, false]);
});

test('AI module: empty stats, RRR intent, commentary player-name grounding, and LLM failure fallback', async () => {
  const empty = card([], 1);
  assert.match(await ask('Who is the top scorer?', empty), /No batting statistics/);
  assert.match(await ask('Who is the best bowler?', empty), /No bowling statistics/);
  assert.match(await ask('What is the required run rate?', empty), /no required run rate/);
  const chase = card([{ runs: 4, bat: 4, bowler: 'K. Verma' }], 2, 11);
  assert.match(await ask('What is the required run rate?', chase), /require [\d.]+ runs per over/);
  assert.match((await summary(empty)).text, /no deliveries recorded/);

  // Player-name grounding rejects hallucinated player names
  assert.equal(grounded('B. Hayes smashes W. Frost for six!', 'K. Verma launches W. Frost for six!'), false);

  // Simulated LLM outage/timeout falls back safely
  const origFetch = global.fetch, origKey = process.env.LLM_API_KEY, origStrict = process.env.LLM_STRICT_MODERATION;
  process.env.LLM_API_KEY = 'test-key';
  global.fetch = async () => { throw new Error('timeout'); };
  try {
    const b = { over: 1, ball: 1, runs: 4, bat: 4, extra: null, wicket: false, batter: 'K. Verma', bowler: 'W. Frost' };
    assert.equal(await commentary(b), 'K. Verma finds the boundary off W. Frost.');
    assert.equal(await abusive('idiot'), true);
    process.env.LLM_STRICT_MODERATION = 'true';
    assert.equal(await abusive('hello friends'), true);
  } finally {
    global.fetch = origFetch;
    if (origKey === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = origKey;
    if (origStrict === undefined) delete process.env.LLM_STRICT_MODERATION; else process.env.LLM_STRICT_MODERATION = origStrict;
  }
});

test('auth edge cases, leaderboard tie-breaking, and Redis leader lock coordination', async t => {
  const kv = new Map();
  const makeRedis = () => ({
    on() {},
    async ping() { return 'PONG'; },
    async subscribe() {},
    async quit() {},
    async publish() { return 0; },
    async set(k, v, mode, ttl, flag) {
      if (flag === 'NX' && kv.has(k)) return null;
      kv.set(k, v); return 'OK';
    },
    async eval(_script, _n, k, val) {
      if (kv.get(k) !== val) return 0;
      return _script.includes('del') ? (kv.delete(k), 1) : 1;
    },
    multi() {
      const ops = [];
      const m = {
        zremrangebyscore() { ops.push(0); return m; },
        zadd() { ops.push(1); return m; },
        zcard() { ops.push(1); return m; },
        pexpire() { ops.push(1); return m; },
        async exec() { return ops.map(v => [null, v]); }
      };
      return m;
    }
  });

  const db = new PGlite();
  const app = await createServer({ db, redis: makeRedis(), sub: makeRedis(), secret: 's', tickMs: 0, admin: { email: 'adm@x.in', password: 'secret123' } });
  t.after(() => app.close({ closeDb: true }));
  await new Promise(r => app.server.listen(0, r));
  const base = `127.0.0.1:${app.server.address().port}`;
  const call = async (path, body, token) => {
    const r = await fetch(`http://${base}/api${path}`, { method: body !== undefined ? 'POST' : 'GET', body: body !== undefined ? JSON.stringify(body) : undefined,
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) } });
    return [r.status, await r.json()];
  };

  // Invalid signup/login input
  assert.equal((await call('/auth/signup', { email: 'bad', password: '123', name: '' }))[0], 400);
  assert.equal((await call('/auth/login', { email: 'missing@x.in', password: 'wrong' }))[0], 401);

  // Invalid & expired JWTs
  assert.equal((await call('/matches/demo/ask', { question: 'score?' }, 'not-a-jwt'))[0], 401);
  const expired = jwt.sign({ id: 99, name: 'Old', role: 'fan' }, 's', { expiresIn: -10 });
  assert.equal((await call('/matches/demo/ask', { question: 'score?' }, expired))[0], 401);

  // Leaderboard tie-breaking (points DESC, correct DESC, name ASC)
  const uB = (await call('/auth/signup', { email: 'b@x.in', password: 'secret123', name: 'Bravo' }))[1];
  const uA = (await call('/auth/signup', { email: 'a2@x.in', password: 'secret123', name: 'Alpha' }))[1];
  await db.query("INSERT INTO predictions VALUES('demo',1,1,1,$1,0,10),('demo',1,1,1,$2,0,10)", [uB.user.id, uA.user.id]);
  const lb = (await call('/matches/demo/leaderboard'))[1].leaderboard;
  assert.deepEqual(lb.map(r => r.name), ['Alpha', 'Bravo']);

  // WaitFor-based WS replay check
  await app.step();
  const got = [];
  const ws = new WebSocket(`ws://${base}/ws?matchId=demo&since=0`);
  t.after(() => ws.close());
  ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') got.push(m.seq); });
  await waitFor(() => got.length === 1);
  assert.deepEqual(got, [1]);

  // Invalid WS cursor & invalid WS token rejected
  const badCursor = new WebSocket(`ws://${base}/ws?matchId=demo&since=-5`);
  const badCursorCode = await new Promise(r => badCursor.on('close', r));
  assert.equal(badCursorCode, 1008);
  const badToken = new WebSocket(`ws://${base}/ws?matchId=demo&since=0&token=invalid`);
  const badTokenCode = await new Promise(r => badToken.on('close', r));
  assert.equal(badTokenCode, 1008);
});

test('WS replay beyond 300 balls, partial summary, moderation false positives, and Redis failure handling', async t => {
  // Partial summary (batting only / bowling only)
  const pSum = await summary({ team: 'India', runs: 4, wickets: 0, overs: '0.1', batters: { 'K. Verma': { r: 4, b: 1, fours: 1, sixes: 0, out: false } }, bowlers: {} });
  assert.equal(pSum.highlights.length, 3);
  assert.match(pSum.highlights[1], /K\. Verma/);
  assert.match(pSum.highlights[2], /No bowling/);

  // Moderation false positive & disguised abuse
  await withAllowLLM(async () => {
    assert.equal(await abusive('die-hard India fan!'), false);
  });
  assert.equal(await abusive('f*ck that'), true);

  // Unexpected LLM moderation response respects fallback
  const origFetch = global.fetch, origKey = process.env.LLM_API_KEY, origStrict = process.env.LLM_STRICT_MODERATION;
  process.env.LLM_API_KEY = 'test-key';
  global.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'MAYBE' } }] }) });
  try {
    process.env.LLM_STRICT_MODERATION = 'false';
    assert.equal(await abusive('great shot'), true);
    delete process.env.LLM_STRICT_MODERATION; // defaults to fail-closed when LLM_API_KEY is set
    assert.equal(await abusive('great shot'), true);
    process.env.LLM_STRICT_MODERATION = 'true';
    assert.equal(await abusive('great shot'), true);
  } finally {
    global.fetch = origFetch;
    if (origKey === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = origKey;
    if (origStrict === undefined) delete process.env.LLM_STRICT_MODERATION; else process.env.LLM_STRICT_MODERATION = origStrict;
  }

  // Redis rate-limiter failure fails closed with 503
  const failingRedis = {
    on() {},
    async subscribe() {},
    async quit() { throw new Error('redis close fail'); },
    async publish() { throw new Error('redis publish fail'); },
    async set() { return 'OK'; },
    async eval() { return 1; },
    multi() {
      const m = { zremrangebyscore: () => m, zadd: () => m, zcard: () => m, pexpire: () => m, async exec() { throw new Error('down'); } };
      return m;
    }
  };
  const dbFail = new PGlite();
  const appFail = await createServer({ db: dbFail, redis: failingRedis, sub: failingRedis, secret: 's', tickMs: 0 });
  t.after(() => appFail.close({ closeDb: true }));
  await new Promise(r => appFail.server.listen(0, r));
  const fRes = await fetch(`http://127.0.0.1:${appFail.server.address().port}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@b.com', password: 'pw' })
  });
  assert.equal(fRes.status, 503);

  // WS replay beyond 300 balls
  const db350 = new PGlite();
  const app350 = await createServer({ db: db350, secret: 's', tickMs: 0 });
  t.after(() => app350.close({ closeDb: true }));
  for (let seq = 1; seq <= 320; seq++) {
    const b = { type: 'ball', seq, game: 1, innings: 1, over: Math.floor((seq - 1) / 6) + 1, ball: ((seq - 1) % 6) + 1, runs: 0, bat: 0, extra: null, wicket: false, batter: 'K. Verma', bowler: 'W. Frost', at: Date.now(), score: { runs: 0, wickets: 0, legal: seq, overs: '0.0', done: false } };
    await db350.query('INSERT INTO balls VALUES($1,$2,$3,$4,$5,$6)', ['demo', seq, 1, 1, b.over, JSON.stringify(b)]);
  }
  await new Promise(r => app350.server.listen(0, r));
  const replayed = [];
  const ws350 = new WebSocket(`ws://127.0.0.1:${app350.server.address().port}/ws?matchId=demo&since=1`);
  t.after(() => ws350.close());
  ws350.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') replayed.push(m.seq); });
  await waitFor(() => replayed.length === 319, 5000, 'expected 319 replayed balls');
  assert.equal(replayed[0], 2);
  assert.equal(replayed.at(-1), 320);
});

test('targeted regressions: openOver final-over, grounded paraphrases, summary metadata, extras, and SW assets', async t => {
  // 1. openOver final-over & innings transitions
  assert.deepEqual(openOver({ game: 1, innings: 1, over: 19, score: { done: false } }), { game: 1, innings: 1, over: 20 });
  assert.equal(openOver({ game: 1, innings: 1, over: 20, score: { done: false } }), null);
  assert.deepEqual(openOver({ game: 1, innings: 1, over: 12, score: { done: true } }), { game: 1, innings: 2, over: 1 });
  assert.deepEqual(openOver({ game: 1, innings: 1, over: 20, score: { done: true } }), { game: 1, innings: 2, over: 1 });
  assert.deepEqual(openOver({ game: 1, innings: 2, over: 20, score: { done: true } }), { game: 2, innings: 1, over: 1 });

  // 2. grounded() accepts valid supported paraphrases, rejects invented facts
  assert.equal(grounded('What a crisp four by K. Verma off W. Frost!', 'K. Verma finds the boundary off W. Frost.'), true);
  assert.equal(grounded('A 4 from K. Verma off W. Frost!', 'K. Verma finds the boundary off W. Frost.'), true);
  assert.equal(grounded('Huge 6 by K. Verma off W. Frost!', 'K. Verma launches W. Frost for six!'), true);
  assert.equal(grounded('Out! W. Frost removes K. Verma.', 'Wicket! W. Frost removes K. Verma.'), true);
  assert.equal(grounded('India lost 3 wickets in 15 overs.', 'India finished on 120/3 in 15.0 overs.'), true);
  assert.equal(grounded('India lost 1 wicket in 15 overs.', 'India finished on 120/0 in 15.0 overs.'), false);
  assert.equal(grounded('He is out!', 'K. Verma talks about the field off W. Frost.'), false);
  assert.equal(grounded('India scored 120/3 in 15.1 overs.', 'India finished on 120/3 in 15.0 overs.'), false);
  assert.equal(grounded('Dot ball from W. Frost.', 'K. Verma launches W. Frost for six!'), false);

  // 3. Extras at legal = 0 keep overs 0.0 and rr 0; completed chase clears rrr
  const extrasOnly = card([
    { runs: 1, bat: 0, extra: 'wd', bowler: 'W. Frost' },
    { runs: 1, bat: 0, extra: 'nb', bowler: 'W. Frost' }
  ], 1);
  assert.deepEqual([extrasOnly.runs, extrasOnly.legal, extrasOnly.overs, extrasOnly.rr, extrasOnly.bowlers['W. Frost'].b], [2, 0, '0.0', 0, 0]);
  const doneChase = card([{ runs: 6, bat: 6, extra: null, wicket: false, bowler: 'K. Verma' }], 2, 5);
  assert.deepEqual([doneChase.done, doneChase.need, doneChase.rrr], [true, 0, null]);

  // 4. Summary WS event carries seq, game, innings and POST /predictions returns 409 during over 20
  const db = new PGlite();
  const app = await createServer({ db, secret: 's', tickMs: 0, admin: { email: 'a@x.in', password: 'secret123' } });
  t.after(() => app.close({ closeDb: true }));
  await new Promise(r => app.server.listen(0, r));
  const base = `127.0.0.1:${app.server.address().port}`;
  const fan = (await (await fetch(`http://${base}/api/auth/signup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 's@x.in', password: 'secret123', name: 'FanS' })
  })).json()).token;

  // Insert 119 legal deliveries (over 20 in progress, not done)
  for (let seq = 1; seq <= 119; seq++) {
    const over = Math.floor((seq - 1) / 6) + 1;
    const ball = ((seq - 1) % 6) + 1;
    const b = { type: 'ball', seq, game: 1, innings: 1, over, ball, runs: 1, bat: 1, extra: null, wicket: false, batter: 'K. Verma', bowler: 'W. Frost', at: Date.now(), score: { team: 'India', field: 'Australia', runs: seq, wickets: 0, legal: seq, overs: `${Math.floor(seq / 6)}.${seq % 6}`, rr: 6, target: null, need: null, left: 120 - seq, rrr: null, batters: { 'K. Verma': { r: seq, b: seq, fours: 0, sixes: 0, out: false } }, bowlers: { 'W. Frost': { r: seq, b: seq, w: 0 } }, striker: 'K. Verma', done: false } };
    await db.query('INSERT INTO balls VALUES($1,$2,$3,$4,$5,$6)', ['demo', seq, 1, 1, over, JSON.stringify(b)]);
  }
  const lockedRes = await fetch(`http://${base}/api/matches/demo/predictions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + fan },
    body: JSON.stringify({ innings: 2, over: 1, bucket: '6-10' })
  });
  assert.equal(lockedRes.status, 409);

  // Subscribe to WS and bowl final ball (120) -> verify summary event has seq: 120, game: 1, innings: 1
  const ws = new WebSocket(`ws://${base}/ws?matchId=demo&since=119`);
  t.after(() => ws.close());
  let summaryMsg = null;
  ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'summary') summaryMsg = m; });
  await new Promise(r => ws.on('open', r));
  await app.step();
  await waitFor(() => summaryMsg !== null, 3000, 'expected summary event');
  assert.equal(summaryMsg.seq, 120);
  assert.equal(summaryMsg.game, 1);
  assert.equal(summaryMsg.innings, 1);
  assert.equal(summaryMsg.highlights.length, 3);

  // 5. All SW precache assets are served with HTTP 200
  for (const asset of ['/', '/style.css', '/app.js', '/manifest.json', '/icon.svg', '/stadium.jpg', '/sw.js']) {
    const res = await fetch(`http://${base}${asset}`);
    assert.equal(res.status, 200, `expected 200 for ${asset}`);
  }
});

test('deployment fixes: pg.Pool tx client reuse, safe admin bootstrap, Redis publish fallback, and full-name grounding', async t => {
  // 1. Unsupported full player name rejected by grounded()
  assert.equal(grounded('Virat Kohli launches W. Frost for six!', 'K. Verma launches W. Frost for six!'), false);

  // 2. Existing fan sharing ADMIN_EMAIL is NOT promoted on startup
  const dbAdmin = new PGlite();
  const app1 = await createServer({ db: dbAdmin, secret: 's', tickMs: 0 });
  await new Promise(r => app1.server.listen(0, r));
  const base1 = `127.0.0.1:${app1.server.address().port}`;
  await fetch(`http://${base1}/api/auth/signup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'target@x.in', password: 'fanpassword', name: 'RealFan' })
  });
  await app1.close();

  const app2 = await createServer({ db: dbAdmin, secret: 's', tickMs: 0, admin: { email: 'target@x.in', password: 'adminpassword' } });
  t.after(() => app2.close({ closeDb: true }));
  await new Promise(r => app2.server.listen(0, r));
  const base2 = `127.0.0.1:${app2.server.address().port}`;
  const fanLogin = await (await fetch(`http://${base2}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'target@x.in', password: 'fanpassword' })
  })).json();
  assert.equal(fanLogin.user.role, 'fan');
  const adminAttempt = await fetch(`http://${base2}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'target@x.in', password: 'adminpassword' })
  });
  assert.equal(adminAttempt.status, 401);

  // 3. pg.Pool-style connect() executes BEGIN..COMMIT on one dedicated client & releases it; Redis publish failure still delivers locally
  const inner = new PGlite();
  let connects = 0, releases = 0;
  const txLogs = [];
  const poolWrapper = {
    query: (q, p) => inner.query(q, p),
    async connect() {
      const id = ++connects;
      return {
        async query(q, p) {
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(q) || /INSERT INTO balls/.test(q)) txLogs.push([id, q.split(' ')[0]]);
          return inner.query(q, p);
        },
        release() { releases++; }
      };
    },
    close: () => inner.close()
  };
  const flakyRedis = {
    on() {},
    async subscribe() {},
    async quit() {},
    async publish() { throw new Error('redis publish down'); },
    async set() { return 'OK'; },
    async eval() { return 1; },
    multi() {
      const m = { zremrangebyscore: () => m, zadd: () => m, zcard: () => m, pexpire: () => m, async exec() { return [[null, 0], [null, 1], [null, 1], [null, 1]]; } };
      return m;
    }
  };
  const appPool = await createServer({ db: poolWrapper, redis: flakyRedis, sub: flakyRedis, secret: 's', tickMs: 0 });
  t.after(() => appPool.close({ closeDb: true }));
  await new Promise(r => appPool.server.listen(0, r));
  const ws = new WebSocket(`ws://127.0.0.1:${appPool.server.address().port}/ws?matchId=demo&since=0`);
  t.after(() => ws.close());
  const received = [];
  ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') received.push(m.seq); });
  await new Promise(r => ws.on('open', r));
  await appPool.step();
  await waitFor(() => received.length === 1, 3000, 'expected local fallback ball delivery');
  assert.deepEqual(received, [1]);
  assert.equal(connects, 1);
  assert.equal(releases, 1);
  assert.deepEqual(txLogs, [[1, 'BEGIN'], [1, 'INSERT'], [1, 'COMMIT']]);
});

test('two-instance shared pub/sub coordination, Redis sub reconnect recovery, and no-ball extra rotation', async t => {
  // 1. No-ball with extra bye/leg-bye odd run rotates strike
  const nbRot = card([{ runs: 2, bat: 0, extra: 'nb', wicket: false, bowler: 'W. Frost' }], 1);
  assert.equal(nbRot.striker, 'S. Nair');
  assert.equal(nbRot.overs, '0.0');

  // 2. Two instances sharing one DB and one Redis pub/sub + lock bus
  const sharedDb = new PGlite();
  const kv = new Map();
  const listeners = new Set();
  const makeBus = () => {
    const handlers = {};
    const client = {
      on(ev, fn) { (handlers[ev] ??= []).push(fn); return client; },
      emit(ev, ...args) { (handlers[ev] || []).forEach(fn => fn(...args)); },
      async ping() { return 'PONG'; },
      async subscribe() { listeners.add(client); },
      async quit() { listeners.delete(client); },
      async publish(ch, raw) { for (const c of listeners) c.emit('message', ch, raw); return listeners.size; },
      async set(k, v, _m, _ttl, flag) { if (flag === 'NX' && kv.has(k)) return null; kv.set(k, v); return 'OK'; },
      async eval(script, _n, k, val) {
        if (kv.get(k) !== val) return 0;
        return script.includes('del') ? (kv.delete(k), 1) : 1;
      },
      multi() {
        const m = { zremrangebyscore: () => m, zadd: () => m, zcard: () => m, pexpire: () => m, async exec() { return [[null, 0], [null, 1], [null, 1], [null, 1]]; } };
        return m;
      }
    };
    return client;
  };

  const sub1 = makeBus(), sub2 = makeBus();
  const inst1 = await createServer({ db: sharedDb, redis: makeBus(), sub: sub1, secret: 's', tickMs: 80 });
  const inst2 = await createServer({ db: sharedDb, redis: makeBus(), sub: sub2, secret: 's', tickMs: 80 });
  t.after(() => inst1.close());
  t.after(() => inst2.close({ closeDb: true }));
  await Promise.all([new Promise(r => inst1.server.listen(0, r)), new Promise(r => inst2.server.listen(0, r))]);

  const c1Seqs = [], c2Seqs = [];
  const ws1 = new WebSocket(`ws://127.0.0.1:${inst1.server.address().port}/ws?matchId=demo&since=0`);
  const ws2 = new WebSocket(`ws://127.0.0.1:${inst2.server.address().port}/ws?matchId=demo&since=0`);
  t.after(() => { ws1.close(); ws2.close(); });
  ws1.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') c1Seqs.push(m.seq); });
  ws2.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') c2Seqs.push(m.seq); });
  await Promise.all([new Promise(r => ws1.on('open', r)), new Promise(r => ws2.on('open', r))]);

  await waitFor(() => c1Seqs.length >= 3 && c2Seqs.length >= 3, 4000, 'expected 3+ balls across both instances');
  assert.deepEqual(c1Seqs.slice(0, 3), [1, 2, 3]);
  assert.deepEqual(c2Seqs.slice(0, 3), [1, 2, 3]);

  // 3. Simulate sub2 reconnect ('ready') recovering a ball missed while unsubscribed
  listeners.delete(sub2);
  const bMissed = await inst1.step();
  listeners.add(sub2);
  sub2.emit('ready');
  await waitFor(() => c2Seqs.includes(bMissed.seq), 3000, 'expected sub2 reconnect catch-up');
});

test('AI reliability: structured commentary grounding, multi-intent Ask, ambiguous surnames, and moderation outage', async () => {
  // 1. Structured ball grounding rejects unsupported runs, wickets, extras, and player names (with or without dots)
  const dotBall = { over: 1, ball: 2, runs: 0, bat: 0, extra: null, wicket: false, batter: 'K. Verma', bowler: 'W. Frost' };
  assert.equal(groundedBall('Quiet dot ball from W. Frost to K. Verma.', dotBall), true);
  assert.equal(groundedBall('K Verma defends W Frost cleanly.', dotBall), true);
  assert.equal(groundedBall('K. Verma hits a four off W. Frost!', dotBall), false);
  assert.equal(groundedBall('Wicket! W. Frost removes K. Verma.', dotBall), false);
  assert.equal(groundedBall('B. Hayes defends W. Frost.', dotBall), false);
  assert.equal(groundedBall('Wide ball from W. Frost.', dotBall), false);

  // Dismissal type validation against b.dismissal
  const bowledWicket = { over: 2, ball: 1, runs: 0, bat: 0, extra: null, wicket: true, dismissal: 'bowled', batter: 'K. Verma', bowler: 'W. Frost' };
  const genericWicket = { over: 2, ball: 1, runs: 0, bat: 0, extra: null, wicket: true, batter: 'K. Verma', bowler: 'W. Frost' };
  assert.equal(groundedBall('Bowled! W. Frost removes K. Verma.', bowledWicket), true);
  assert.equal(groundedBall('Caught! K. Verma is out off W. Frost.', bowledWicket), false);
  assert.equal(groundedBall('LBW! W. Frost removes K. Verma.', genericWicket), false);
  assert.equal(groundedBall('Run out! K. Verma is out.', genericWicket), false);
  assert.equal(groundedBall('Wicket! W. Frost removes K. Verma.', genericWicket), true);

  const origFetch = global.fetch, origKey = process.env.LLM_API_KEY, origStrict = process.env.LLM_STRICT_MODERATION;
  process.env.LLM_API_KEY = 'test-key';
  delete process.env.LLM_STRICT_MODERATION;
  global.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'K. Verma smashes W. Frost for 6!' } }] }) });
  try {
    // Hallucinated 6 on a dot ball falls back to deterministic template
    assert.equal(await commentary(dotBall), 'Dot ball. W. Frost keeps K. Verma quiet.');
    // Moderation outage fails closed even if LLM_STRICT_MODERATION=false when LLM_API_KEY is configured
    global.fetch = async () => { throw new Error('timeout'); };
    assert.equal(await abusive('hello everyone'), true);
    process.env.LLM_STRICT_MODERATION = 'false';
    assert.equal(await abusive('hello everyone'), true);
    assert.equal(await abusive('ch*tiya'), true);
  } finally {
    global.fetch = origFetch;
    if (origKey === undefined) delete process.env.LLM_API_KEY; else process.env.LLM_API_KEY = origKey;
    if (origStrict === undefined) delete process.env.LLM_STRICT_MODERATION; else process.env.LLM_STRICT_MODERATION = origStrict;
  }

  // 2. Ask-the-match: supported multi-intent pairs answer deliberately; unsupported multi-intent requests clarification
  const s = card([
    { runs: 4, bat: 4, extra: null, wicket: false, bowler: 'W. Frost' },
    { runs: 1, bat: 1, extra: null, wicket: false, bowler: 'W. Frost' },
    { runs: 0, bat: 0, extra: null, wicket: true, bowler: 'W. Frost' }
  ], 1);
  const multi = await ask('What is the score and run rate?', s);
  assert.match(multi, /India are 5\/1 after 0\.3 overs/);
  assert.match(multi, /scoring at 10 an over/);
  assert.match(await ask('Tell me top scorer, boundaries, and wickets', s), /multiple questions/i);

  // First-innings scope protection when in second innings without firstInnings context
  const inn2 = card([{ runs: 4, bat: 4, extra: null, wicket: false, bowler: 'K. Verma' }], 2, 10);
  assert.match(await ask('What was the first innings score?', inn2), /First-innings data is not available/);

  // 3. Ask-the-match: bowler lookup and player-name collision disambiguation
  const bowlerAns = await ask('How is W. Frost bowling?', s);
  assert.match(bowlerAns, /W\. Frost has 1 wicket\(s\) for 5 runs in 0\.3 overs/);

  const collisionScore = {
    team: 'India', field: 'Australia', runs: 25, wickets: 0, legal: 12, overs: '2.0', rr: 12.5,
    target: null, need: null, left: 108, rrr: null, done: false,
    batters: { 'K. Verma': { r: 15, b: 7, fours: 2, sixes: 0, out: false }, 'R. Verma': { r: 10, b: 5, fours: 1, sixes: 0, out: false } },
    bowlers: {}
  };
  assert.match(await ask('How many runs has Verma scored?', collisionScore), /Multiple players match/);
  assert.match(await ask('Compare K. Verma and R. Verma', collisionScore), /Multiple players match/);
  assert.match(await ask('How many runs has R. Verma scored?', collisionScore), /R\. Verma has 10 runs off 5 balls/);

  // 4. Ordinary commentary words not falsely rejected as player names; all supported dismissal types
  const sixBall = { over: 3, ball: 4, runs: 6, bat: 6, extra: null, wicket: false, batter: 'K. Verma', bowler: 'W. Frost' };
  assert.equal(groundedBall('Great Shot! K. Verma launches W. Frost for six!', sixBall), true);
  assert.equal(groundedBall('A Brilliant Hit by K. Verma off W. Frost!', sixBall), true);
  assert.equal(groundedBall('Virat Kohli launches W. Frost for six!', sixBall), false);

  for (const [dismissal, phrase] of [
    ['bowled', 'Bowled! W. Frost removes K. Verma.'],
    ['caught', 'Caught! K. Verma departs off W. Frost.'],
    ['lbw', 'LBW! W. Frost traps K. Verma.'],
    ['stumped', 'Stumped! K. Verma is out off W. Frost.'],
    ['run_out', 'Run out! K. Verma is out.']
  ]) {
    assert.equal(groundedBall(phrase, { ...genericWicket, dismissal }), true, `expected ${dismissal} to pass`);
  }

  // 5. Substring-safe moderation (no false positives) + missing LLM_API_KEY fails closed in every environment
  await withAllowLLM(async () => {
    assert.equal(await abusive('class hit!'), false);
    assert.equal(await abusive('oxymoron'), false);
  });
  assert.equal(await abusive('sh1t'), true);
  assert.equal(await abusive('f.u.c.k'), true);

  const origNodeEnv = process.env.NODE_ENV;
  delete process.env.LLM_API_KEY;
  process.env.NODE_ENV = 'development';
  try {
    assert.equal(await abusive('hello everyone'), true);
    process.env.NODE_ENV = 'production';
    assert.equal(await abusive('hello everyone'), true);
  } finally {
    if (origNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = origNodeEnv;
  }

  // 5b. Fabricated first name with valid surname rejected; summary rejects specific dismissal from generic wicket
  assert.equal(groundedBall('John Verma hits a six off W. Frost!', sixBall), false);
  assert.equal(groundedBall('john verma hits a six off w. frost!', sixBall), false);
  assert.equal(grounded('K. Verma was caught off W. Frost.', 'Wicket! W. Frost removes K. Verma.'), false);
  assert.equal(grounded('India lost 3 wickets.', 'India finished on 120/3 in 15.0 overs.'), true);
  assert.equal(grounded('India lost 3 wickets, including a run out.', 'India finished on 120/3 in 15.0 overs.'), false);
  assert.equal(grounded('K. Verma was bowled by W. Frost.', 'K. Verma was bowled by W. Frost.'), true);

  // 5c. Initial + surname matching without space/dot resolves surname collisions
  assert.match(await ask('How many runs has r.verma scored?', collisionScore), /R\. Verma has 10 runs off 5 balls/);
  assert.match(await ask('How many runs has k verma scored?', collisionScore), /K\. Verma has 15 runs off 7 balls/);

  // 5d. Missing statistics return unavailable-data responses rather than misleading zero/120 fallbacks
  const partialScore = { team: 'India', batters: {}, bowlers: {} };
  assert.match(await ask('How many overs left?', partialScore), /unavailable/);
  assert.match(await ask('What is the score?', partialScore), /unavailable/);
  assert.match(await ask('What is the run rate?', partialScore), /unavailable/);
  assert.match(await ask('How many wickets?', partialScore), /unavailable/);
  const realZero = { team: 'India', runs: 0, wickets: 0, overs: '0.0', left: 120, rr: 0, batters: {}, bowlers: {} };
  assert.match(await ask('What is the score?', realZero), /India are 0\/0 after 0\.0 overs/);

  // 6. HTTP error, malformed JSON, target score, capitalized intent, unknown player, summary fallback, and malformed inputs
  process.env.LLM_API_KEY = 'test-key';
  const prevFetch = global.fetch;
  try {
    global.fetch = async () => ({ ok: false, status: 500 });
    assert.equal(await abusive('hello everyone'), true);
    global.fetch = async () => ({ ok: true, json: async () => { throw new SyntaxError('bad json'); } });
    assert.equal(await abusive('hello everyone'), true);
    global.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'India scored 999 runs!' } }] }) });
    const fallbackSum = await summary(s);
    assert.match(fallbackSum.text, /India finished on 5\/1 in 0\.3 overs/);
  } finally {
    global.fetch = prevFetch;
    delete process.env.LLM_API_KEY;
  }

  assert.match(await ask('What is the target score?', inn2), /Target 10/);
  assert.match(await ask('Who is the Top Scorer?', s), /top scorer with \d+/);
  assert.match(await ask('How many runs has Virat Kohli scored?', s), /can’t answer/);
  assert.match(await ask('What has H. Gill done?', s), /has not batted or bowled/);

  // Malformed inputs do not crash any exported function
  assert.equal(grounded(null, null), false);
  assert.equal(groundedBall(null, null), false);
  assert.equal(await commentary(null), 'Ball update unavailable.');
  assert.equal(await abusive(null), true);
  assert.match(await ask(null, null), /can’t answer/);
  assert.match(await ask('score?', null), /No balls/);
  assert.match((await summary(null)).text, /no deliveries recorded/);

  // 7. Case-insensitive unknown player detection, strict boundary stats, and roster-level surname check
  assert.match(await ask("what is r. sharma's score?", s), /can’t answer/);
  const missingBound = { team: 'India', runs: 10, wickets: 0, overs: '1.0', left: 114, rr: 10, batters: { 'K. Verma': { r: 10, b: 6 } }, bowlers: {} };
  assert.match(await ask('How many boundaries?', missingBound), /unavailable/);
  const zeroBound = { team: 'India', runs: 4, wickets: 0, overs: '1.0', left: 114, rr: 4, batters: { 'K. Verma': { r: 4, b: 6, fours: 0, sixes: 0 } }, bowlers: {} };
  assert.match(await ask('How many boundaries?', zeroBound), /0 fours and 0 sixes/);
  assert.match(await ask('How many runs has verma scored?', collisionScore), /Multiple players match/);
});
