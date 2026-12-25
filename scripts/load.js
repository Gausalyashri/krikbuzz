// Usage: node scripts/load.js https://your-app.example.com
import WebSocket from 'ws';
const url = (process.argv[2] || 'http://localhost:3000').replace(/^http/, 'ws');
const { since } = await (await fetch((process.argv[2] || 'http://localhost:3000') + '/api/matches/demo')).json();
const got = new Map(), lat = [], start = Date.now();
const all = Array.from({ length: 50 }, () => new WebSocket(`${url}/ws?matchId=demo&since=${since}`).on('message', d => {
  const m = JSON.parse(d);
  if (m.type === 'ball' && m.at > start + 3000) { got.set(m.seq, (got.get(m.seq) || 0) + 1); lat.push(Date.now() - m.at); }
}));
setTimeout(() => {
  const full = [...got.values()].filter(n => n === 50).length;
  console.log(`balls ${got.size}, reached all 50: ${full}, worst latency ${Math.max(...lat)} ms (needs synced clocks)`);
  all.forEach(w => w.close()); process.exit();
}, 30000);
