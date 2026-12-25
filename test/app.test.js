import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import WebSocket from 'ws';
import { createServer } from '../src/server.js';
import { card, nextBall, points, openOver, TEAMS } from '../src/game.js';
import { grounded, summary, ask, abusive, commentary } from '../src/ai.js';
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
  for (let i = 0; i < 4; i++) assert.equal((await call('/matches/demo/chat', { text: 'go India' }, fan))[0], 201);
  assert.equal((await call('/matches/demo/chat', { text: 'again' }, fan))[0], 429);
  assert.match((await call('/matches/demo/ask', { question: 'Who is the top scorer?' }, fan))[1].answer, /top scorer with \d+/);
  assert.match((await call('/matches/demo/ask', { question: 'Will it rain?' }, fan))[1].answer, /can’t answer/);
  const pk = await call('/push/public-key');
  assert.equal(pk[0], 200);
  assert.ok(pk[1].publicKey.length > 20);
  assert.equal((await call('/push/subscribe', { endpoint: 'invalid' }))[0], 400);
  assert.equal((await call('/push/subscribe', { endpoint: 'https://push.example/sub/1', keys: { p256dh: 'k1', auth: 'a1' } }))[0], 201);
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

  for (let i = 0; i < 5; i++) assert.equal((await call('/matches/demo/chat', { text: 'nice shot' }, fan))[0], 201);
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
    { runs: 1, bat: 0, extra: 'nb', wicket: false, bowler: 'W. Frost' }, // no-ball, not legal
    { runs: 2, bat: 0, extra: 'wd', wicket: false, bowler: 'W. Frost' }, // wide + 1 run -> rotates to K. Verma
    null, // invalid entry ignored
    { runs: 0, bat: 0, extra: null, wicket: true, bowler: 'W. Frost' }, // K. Verma out, A. Rao enters
  ];
  const c = card(seq, 1);
  assert.equal(c.runs, 7);
  assert.equal(c.wickets, 1);
  assert.equal(c.overs, '0.3');
  assert.equal(c.striker, 'A. Rao');
  assert.equal(c.batters['K. Verma'].out, true);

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
});
