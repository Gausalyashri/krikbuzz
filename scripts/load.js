// Usage: node scripts/load.js https://your-app.example.com
import WebSocket from 'ws';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const wsBase = base.replace(/^http/, 'ws');
const CLIENTS = 50;
const DURATION_MS = 30000;

const { since } = await (await fetch(`${base}/api/matches/demo`)).json();
const seenBySeq = new Map();
const lat = [];
let errors = 0;
let duplicates = 0;
let outOfOrder = 0;
let opened = 0;
const start = Date.now();

const all = Array.from({ length: CLIENTS }, (_, idx) => {
  let lastSeq = 0;
  const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${since}`);
  ws.on('open', () => { opened++; });
  ws.on('error', () => { errors++; });
  ws.on('message', d => {
    let m;
    try { m = JSON.parse(d); } catch { errors++; return; }
    if (m.type !== 'ball') return;
    if (m.at > start + 3000) {
      if (lastSeq && m.seq < lastSeq) outOfOrder++;
      if (lastSeq && m.seq === lastSeq) duplicates++;
      lastSeq = m.seq;
      let set = seenBySeq.get(m.seq);
      if (!set) { set = new Set(); seenBySeq.set(m.seq, set); }
      if (set.has(idx)) duplicates++;
      else set.add(idx);
      lat.push(Date.now() - m.at);
    }
  });
  return ws;
});

const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null;

setTimeout(() => {
  lat.sort((a, b) => a - b);
  const full = [...seenBySeq.values()].filter(s => s.size === CLIENTS).length;
  const summary = {
    clients: CLIENTS,
    opened,
    errors,
    balls: seenBySeq.size,
    reachedAllClients: full,
    duplicates,
    outOfOrder,
    p50Ms: pct(lat, 0.5),
    p95Ms: pct(lat, 0.95),
    p99Ms: pct(lat, 0.99),
    maxMs: lat.at(-1) ?? null,
    note: 'Latency uses Date.now() - ball.at (accurate when client and server clocks are synced).'
  };
  console.log(JSON.stringify(summary, null, 2));
  all.forEach(w => w.close());
  process.exit(errors > 0 || duplicates > 0 || outOfOrder > 0 || full !== seenBySeq.size ? 1 : 0);
}, DURATION_MS);
