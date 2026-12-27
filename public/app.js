const $ = s => document.querySelector(s), API = '/api/matches/demo';
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const load = k => { try { return JSON.parse(localStorage[k]); } catch { return null; } };
let user = load('user'), balls = [], since = 0, open, ws, tab = 'Scorecard', retry = 1000, retryTimer = null, lastFeedSeq = 0;

async function api(path, body) {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(user && { authorization: 'Bearer ' + user.token }) } });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && user && !path.includes('/auth/')) setUser(null);
  if (!r.ok) throw Error(d.error || `Request failed (${r.status})`);
  return d;
}
const fly = () => { const b = $('#ball'); b.classList.remove('fly'); void b.offsetWidth; b.classList.add('fly'); };
const NAV = [['Live', '🏠'], ['Commentary', '💬'], ['Predictions', '🔮'], ['Leaderboard', '🏆'], ['Chat', '💭'], ['Ask', '✦']];
NAV.forEach(([n, ic]) => {
  const b = document.createElement('button'), v = n.toLowerCase();
  b.textContent = `${ic} ${n}`; b.setAttribute('aria-current', v === 'live');
  b.onclick = () => {
    document.body.dataset.v = v;
    document.querySelectorAll('nav button').forEach(x => x.setAttribute('aria-current', x === b));
    document.querySelectorAll('.p').forEach(p => p.classList.toggle('shown', (p.dataset.s || '').includes(v)));
    if (v === 'live' || v === 'commentary') $('#feed').scrollTop = $('#feed').scrollHeight;
  };
  $('nav').append(b);
});
function setUser(u) {
  user = u;
  try { u ? localStorage.user = JSON.stringify(u) : localStorage.removeItem('user'); } catch {}
  $('#user').textContent = u ? `${u.user.name} (log out)` : 'Log in';
  $('#bowl').hidden = u?.user.role !== 'admin';
  board();
}
const need = () => { if (user) return true; $('#auth').showModal(); return false; };
$('#user').onclick = () => user ? setUser(null) : $('#auth').showModal();
$('#close').onclick = () => $('#auth').close();
$('#authForm').onsubmit = async e => {
  e.preventDefault();
  try { setUser(await api('/api/auth/' + e.submitter.value, Object.fromEntries(new FormData(e.target)))); $('#auth').close(); $('#authErr').textContent = ''; }
  catch (x) { $('#authErr').textContent = x.message; }
};
const label = b => b.wicket ? 'W' : b.extra ? b.extra : b.bat;
const rows = o => o.map(([a, b]) => `<div class="kv"><span>${esc(a)}</span><b>${esc(b)}</b></div>`).join('');
const FLAG = {
  India: '<svg class="flag" viewBox="0 0 30 20" aria-hidden="true"><rect width="30" height="6.7" fill="#FF9933"/><rect y="6.7" width="30" height="6.6" fill="#fff"/><rect y="13.3" width="30" height="6.7" fill="#138808"/><circle cx="15" cy="10" r="2.4" fill="none" stroke="#000080" stroke-width="1"/></svg>',
  Australia: '<svg class="flag" viewBox="0 0 30 20" aria-hidden="true"><rect width="30" height="20" fill="#00008B"/><rect width="14" height="10" fill="#012169"/><path d="M0 0L14 10M14 0L0 10" stroke="#fff" stroke-width="1.6"/><path d="M7 0V10M0 5H14" stroke="#fff" stroke-width="2.5"/><path d="M7 0V10M0 5H14" stroke="#C8102E" stroke-width="1.4"/><circle cx="22" cy="5" r="1.1" fill="#fff"/><circle cx="25" cy="9" r="1" fill="#fff"/><circle cx="22" cy="14" r="1.2" fill="#fff"/><circle cx="18" cy="10" r="1" fill="#fff"/><circle cx="7" cy="15" r="1.6" fill="#fff"/></svg>'
};

function render() {
  const b = balls.at(-1); if (!b) return;
  const s = b.score, cur = balls.filter(x => x.innings === b.innings), first = balls.filter(x => x.innings === 1).at(-1)?.score;
  const sc = t => s.team === t ? s : b.innings === 2 ? first : null;
  const show = t => sc(t) ? `${sc(t).runs}/${sc(t).wickets}` : (b.innings === 2 && s.target !== null && s.field === t ? `Target ${s.target}` : 'Yet to bat');
  const ov = t => sc(t) ? `${sc(t).overs} ov` : '';
  const needText = s.target === null
    ? (s.done ? `${s.team} innings complete · Target ${s.runs + 1}` : `${s.team} batting first`)
    : s.done ? (s.runs >= s.target ? `${s.team} win!` : s.runs === s.target - 1 ? 'Match tied' : `${s.field} win by ${s.target - 1 - s.runs} runs`)
    : `${s.team} need ${s.need} runs from ${s.left} balls`;
  const badge = s.done ? (s.target === null ? 'INNINGS BREAK' : 'FINAL') : '● LIVE';
  $('#need').textContent = needText;
  $('#teams').innerHTML = ['India', 'Australia'].map(t => `<div>${FLAG[t]}<small>${t.toUpperCase()}</small>${show(t)}<small>${sc(t) ? sc(t).overs + ' OVERS' : ''}</small></div>`).join('<em>VS</em>');
  $('#summaryCard').innerHTML = `<div class="card-head"><h2>IND vs AUS</h2><span class="live-pill">${badge}</span></div>` +
    `<div class="sum-teams"><div class="sum-row"><span>${FLAG.India} IND</span><b>${show('India')} <small>${ov('India')}</small></b></div><div class="sum-row"><span>${FLAG.Australia} AUS</span><b>${show('Australia')} <small>${ov('Australia')}</small></b></div></div>` +
    `<p class="muted">${esc(needText)}</p>` +
    `<div class="sum-stats"><div><span>CRR</span><b>${s.rr}</b></div><div><span>RRR</span><b>${s.rrr ?? '–'}</b></div><div><span>Target</span><b>${s.target ?? '–'}</b></div></div>`;
  const feedEl = $('#feed'), isNewBall = b.seq > lastFeedSeq;
  feedEl.innerHTML = cur.map((x, idx) => `<li data-seq="${x.seq}" class="${isNewBall && idx === cur.length - 1 ? 'feed-in' : ''}"><span>${x.over}.${x.ball}</span><b class="n b${label(x)}">${label(x)}</b><span style="flex:1">${esc(x.commentary || (x.wicket ? 'Wicket!' : x.runs + ' run(s)'))}</span></li>`).join('');
  if (isNewBall) { lastFeedSeq = b.seq; feedEl.scrollTop = feedEl.scrollHeight; }
  $('#line').textContent = b.summary?.text || b.commentary || '';
  $('#count').textContent = s.done
    ? (s.target === null ? `Innings break · ${s.team} ${s.runs}/${s.wickets} (${s.overs} ov)` : `Match complete · ${needText}`)
    : `● Live · Ball ${s.legal} of 120`;
  const names = ['Scorecard', 'Key stats', 'Partnerships', 'Manhattan', 'Summary'];
  $('#tabs').innerHTML = names.map(n => `<button role="tab" aria-selected="${n === tab}">${n}</button>`).join('');
  document.querySelectorAll('#tabs button').forEach(x => x.onclick = () => { tab = x.textContent; render(); });
  const bats = Object.entries(s.batters), bowl = Object.entries(s.bowlers);
  let html = '';
  if (tab === 'Scorecard') {
    const batRows = rows(bats.map(([n, p]) => [n + (p.out ? ' (out)' : ''), `${p.r} (${p.b})`]));
    const bowlRows = rows(bowl.map(([n, w]) => [n, `${w.w}/${w.r} (${Math.floor(w.b / 6)}.${w.b % 6})`]));
    html = `<div class="sc-grid"><div class="sc-col"><h3>${esc(s.team)} Batting</h3>${batRows}</div><div class="sc-col"><h3>Bowling</h3>${bowlRows}</div><div class="sc-col"><h3>Run Rate</h3><div class="gauge" style="--v:${Math.min(s.rr * 15, 180)}" role="img" aria-label="Run rate ${s.rr}"><b>${s.rr}</b></div></div></div>`;
  }
  if (tab === 'Key stats') html = rows([['Fours', bats.reduce((n, [, p]) => n + p.fours, 0)], ['Sixes', bats.reduce((n, [, p]) => n + p.sixes, 0)], ['Dot balls', cur.filter(x => !x.runs).length], ['Extras', cur.filter(x => x.extra).reduce((n, x) => n + x.runs, 0)], ['Run rate', s.rr]]);
  if (tab === 'Partnerships') { let r = 0, i = 1; const out = []; for (const x of cur) { r += x.runs; if (x.wicket) { out.push([`Wicket ${i++}`, r]); r = 0; } } html = rows([...out, ['Current', r]]); }
  if (tab === 'Manhattan') { const o = []; cur.forEach(x => o[x.over - 1] = (o[x.over - 1] || 0) + x.runs); html = `<div class="bars" role="img" aria-label="Runs per over: ${o.join(', ')}">${o.map(r => `<i title="${r} runs" style="height:${Math.min(r * 4, 100)}%"></i>`).join('')}</div>`; }
  if (tab === 'Summary') { const sumBall = balls.filter(x => x.summary).at(-1); const sum = sumBall?.summary; html = sum ? `<h3>Innings ${sum.innings ?? sumBall.innings} Summary</h3><p>${esc(sum.text)}</p><ul>${sum.highlights.map(h => `<li>${esc(h)}</li>`).join('')}</ul>` : '<p class="muted">The summary appears when an innings ends.</p>'; }
  $('#tabBody').innerHTML = html;
}
function predictions() {
  const last = balls.at(-1);
  if (last) {
    const inn = last.innings, game = last.game;
    open = last.score.done ? (inn === 1 ? { game, innings: 2, over: 1 } : { game: game + 1, innings: 1, over: 1 })
      : last.over < 20 ? { game, innings: inn, over: last.over + 1 } : null;
  }
  if (!open) {
    $('#openText').textContent = 'Final over in progress. Next innings opens when it finishes.';
    $('#buckets').dataset.key = 'closed';
    $('#buckets').innerHTML = '<button disabled>Locked</button>';
    return;
  }
  $('#openText').textContent = `Innings ${open.innings}, over ${open.over}. Locks when it starts.`;
  const key = `${open.game}.${open.innings}.${open.over}`;
  if ($('#buckets').dataset.key === key) return;
  $('#buckets').dataset.key = key; $('#buckets').innerHTML = '';
  for (const bucket of ['0-5', '6-10', '11+']) {
    const el = document.createElement('button'); el.textContent = bucket;
    el.onclick = async () => {
      if (!need()) return;
      try {
        await api(API + '/predictions', { ...open, bucket });
        $('#buckets').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === el));
      } catch (x) { $('#openText').textContent = x.message; }
    };
    $('#buckets').append(el);
  }
}
async function board() {
  try {
    const { leaderboard } = await api(API + '/leaderboard');
    $('#board').innerHTML = leaderboard.map((p, i) => {
      const me = p.userId === user?.user.id;
      return `<li class="lb-row ${me ? 'me' : ''}"><span>#${i + 1}</span><span>${esc(p.name)}${me ? '<span class="you-tag">You</span>' : ''}</span><span class="lb-sub">${p.correct ?? 0} exact</span><b>${p.points} pts</b></li>`;
    }).join('') || '<li class="empty-state">No predictions yet. Pick an over bucket to score points!</li>';
  } catch { $('#board').innerHTML = '<li class="empty-state">Leaderboard unavailable. It will retry after the over.</li>'; }
}
function chat(m) {
  const list = $('#chat'); if (!list.dataset.has) { list.innerHTML = ''; list.dataset.has = 1; }
  list.insertAdjacentHTML('beforeend', `<li><span><b>${esc(m.name)}</b> ${esc(m.text)}</span></li>`);
  while (list.children.length > 60) list.firstChild.remove();
  list.scrollTop = list.scrollHeight;
}
function connect() {
  clearTimeout(retryTimer);
  const seq = balls.at(-1)?.seq ?? since;
  if (ws && ws.readyState < 2) { ws.onclose = null; ws.close(); }
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=demo&since=${seq}`);
  ws.onopen = () => { retry = 1000; $('#status').textContent = ''; };
  ws.onclose = () => {
    $('#status').textContent = 'Reconnecting. Missed balls will be replayed.';
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retry);
    retry = Math.min(retry * 2, 10000);
  };
  ws.onmessage = e => {
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    const prev = balls.at(-1);
    if (m.type === 'ball') {
      if (prev && m.seq <= prev.seq) return;
      if (prev && m.seq > prev.seq + 1) return ws.close();
      if (prev && m.game !== prev.game) balls = [];
      balls.push(m);
      if (m.wicket && Date.now() - m.at < 5000) {
        fly();
        if (window.Notification?.permission === 'granted') {
          navigator.serviceWorker?.ready.then(r => r.showNotification('Wicket!', { body: `${m.batter} is out. ${m.score.runs}/${m.score.wickets}` })).catch(() => {});
        }
      }
      try { localStorage.balls = JSON.stringify(balls.slice(-260)); } catch {}
      render(); predictions();
    } else if (m.type === 'commentary' || m.type === 'summary') {
      if (!Number.isInteger(m.seq)) return;
      const b = balls.find(x => x.seq === m.seq);
      if (!b) return;
      if (m.type === 'summary' && ((m.game != null && b.game !== m.game) || (m.innings != null && b.innings !== m.innings))) return;
      if (m.type === 'commentary') b.commentary = m.text; else b.summary = m;
      try { localStorage.balls = JSON.stringify(balls.slice(-260)); } catch {}
      render();
    } else if (m.type === 'chat') chat(m); else if (m.type === 'leaderboard') board();
  };
}
for (const [id, path, key] of [['#chatForm', '/chat', 'text'], ['#askForm', '/ask', 'question']]) $(id).onsubmit = async e => {
  e.preventDefault(); if (!need()) return;
  const input = e.target.elements.t, out = $('#answer'), val = input.value.trim();
  if (!val) return;
  let pending;
  if (key === 'question') {
    input.value = '';
    out.insertAdjacentHTML('beforeend', `<div class="qa-msg u"><b>You</b>${esc(val)}</div>`);
    pending = document.createElement('div');
    pending.className = 'qa-msg a';
    pending.innerHTML = '<b>AI Match Analyst</b>Checking the match data…';
    out.append(pending);
    out.scrollTop = out.scrollHeight;
  }
  try {
    const r = await api(API + path, { [key]: val });
    if (r.answer) { pending.innerHTML = `<b>AI Match Analyst</b>${esc(r.answer)}`; out.scrollTop = out.scrollHeight; }
    else { input.value = ''; input.placeholder = 'Type a message…'; }
  } catch (x) {
    if (key === 'question') { pending.innerHTML = `<b>AI Match Analyst</b>${esc(x.message)}`; out.scrollTop = out.scrollHeight; }
    else { input.value = ''; input.placeholder = x.message; }
  }
};
const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
$('#mic').hidden = !Speech;
$('#mic').onclick = () => { const r = new Speech(); r.lang = 'en-IN'; r.onresult = e => { $('#askForm').elements.t.value = e.results[0][0].transcript; $('#askForm').requestSubmit(); }; r.start(); };
const b64ToU8 = s => Uint8Array.from(atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
$('#bell').onclick = async () => {
  if (!window.Notification) return ($('#bell').title = 'Alerts unsupported');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return ($('#bell').textContent = '🔕');
  try {
    const reg = await navigator.serviceWorker?.ready;
    if (reg?.pushManager && user) {
      const { publicKey } = await api('/api/push/public-key');
      const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(publicKey) });
      await api('/api/push/subscribe', sub.toJSON());
    }
    $('#bell').textContent = '🔔✓';
  } catch { $('#bell').textContent = '🔔✓'; }
};
$('#bowl').onclick = () => api(API + '/simulate', {}).catch(x => $('#status').textContent = x.message);
const img = new Image(); img.onload = () => $('#hero').classList.add('photo'); img.src = 'stadium.jpg';
navigator.serviceWorker?.register('sw.js');
(async function start() {
  try {
    const d = await api(API);
    balls = []; since = d.since; open = d.open;
    $('#chat').innerHTML = ''; delete $('#chat').dataset.has;
    d.chat.forEach(chat); setUser(user); predictions(); connect();
  } catch {
    balls = load('balls') || []; render();
    $('#status').textContent = 'Offline. Showing the last saved scorecard.'; setTimeout(start, 5000);
  }
})();
