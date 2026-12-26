// Pure cricket rules: no I/O, so they are unit tested directly.
export const TEAMS = {
  India: ['K. Verma','S. Nair','A. Rao','V. Iyer','R. Menon','H. Gill','D. Shah','M. Khan','J. Das','P. Singh','T. Bose'],
  Australia: ['L. Carter','B. Hayes','N. Walsh','O. Reid','C. Lawson','E. Brooks','F. Nolan','G. Price','I. Ward','Q. Dunn','W. Frost'] };
export const side = inn => inn === 1 ? ['India','Australia'] : ['Australia','India'];

export function card(balls, inn, target = null) {
  if (inn !== 1 && inn !== 2) throw new RangeError('Innings must be 1 or 2');
  if (target !== null && (!Number.isInteger(target) || target < 1)) throw new RangeError('Target must be a positive integer');
  const [bat, field] = side(inn), batters = {}, bowlers = {};
  let runs = 0, wickets = 0, legal = 0, crease = [0, 1], next = 2;
  for (const b of Array.isArray(balls) ? balls : []) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new TypeError('Invalid delivery');
    const bRuns = b.runs, bBat = b.bat ?? 0;
    if (!Number.isInteger(bRuns) || bRuns < 0 || !Number.isInteger(bBat) || bBat < 0 || bBat > bRuns) {
      throw new RangeError('Invalid runs on delivery');
    }
    if (b.extra != null && b.extra !== 'wd' && b.extra !== 'nb') throw new RangeError('Invalid extra type');
    if (b.wicket != null && typeof b.wicket !== 'boolean') throw new TypeError('Invalid wicket flag');
    if (b.bowler != null && (typeof b.bowler !== 'string' || !b.bowler.trim())) throw new TypeError('Invalid bowler');
    if (wickets >= 10 || legal >= 120 || (target !== null && runs >= target)) break;
    const extra = b.extra || null;
    const strikerName = TEAMS[bat]?.[crease[0]];
    if (!strikerName) break;
    const s = batters[strikerName] ??= { r: 0, b: 0, fours: 0, sixes: 0, out: false };
    const w = bowlers[b.bowler || TEAMS[field][10]] ??= { r: 0, b: 0, w: 0 };
    runs += bRuns; w.r += bRuns; s.r += bBat;
    if (bBat === 4) s.fours++;
    if (bBat === 6) s.sixes++;
    if (!extra) { s.b++; legal++; w.b++; }
    if (b.wicket) {
      wickets++;
      if (b.dismissal !== 'run_out') w.w++;
      s.out = true;
      crease[0] = next++;
    } else if (bBat % 2 || (extra === 'wd' && (bRuns - 1) % 2 === 1)) crease.reverse();
    if (!extra && legal % 6 === 0) crease.reverse();
  }
  const done = wickets >= 10 || legal >= 120 || (target !== null && runs >= target);
  return { team: bat, field, runs, wickets, legal, overs: `${Math.floor(legal / 6)}.${legal % 6}`,
    rr: legal ? +(runs * 6 / legal).toFixed(2) : 0, target,
    need: target === null ? null : Math.max(target - runs, 0), left: 120 - legal,
    rrr: target !== null && !done && legal < 120 ? +(Math.max(target - runs, 0) * 6 / (120 - legal)).toFixed(2) : null,
    batters, bowlers, striker: TEAMS[bat]?.[crease[0]] || null, done };
}

export function nextBall(prev, inn, rnd = Math.random, target = null) {
  const c = card(prev, inn, target), x = rnd();
  if (c.done) throw new Error('Innings already complete');
  const over = Math.floor(c.legal / 6) + 1;
  const b = { over, ball: c.legal % 6 + 1, runs: 0, bat: 0, extra: null, wicket: false,
    batter: c.striker, bowler: TEAMS[c.field][10 - (over - 1) % 5] };
  if (x < 0.03) { b.extra = 'wd'; b.runs = 1; }
  else if (x < 0.04) { b.extra = 'nb'; b.runs = 1; }
  else if (x < 0.09) b.wicket = true;
  else b.runs = b.bat = x < 0.40 ? 0 : x < 0.70 ? 1 : x < 0.79 ? 2 : x < 0.80 ? 3 : x < 0.92 ? 4 : 6;
  return b;
}

export const bucketOf = runs => runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
export const points = (guess, actual) => guess === actual ? 10 : Math.abs(guess - actual) === 1 ? 3 : 0;

// The only over a fan may predict: the next one that has not started, or null while the 20th over is in progress.
export function openOver(last) {
  if (!last) return { game: 1, innings: 1, over: 1 };
  const { game, innings, over } = last;
  if (last.score?.done) return innings === 1 ? { game, innings: 2, over: 1 } : { game: game + 1, innings: 1, over: 1 };
  return over < 20 ? { game, innings, over: over + 1 } : null;
}

export const template = b => b.wicket ? `Wicket! ${b.bowler} removes ${b.batter}.`
  : b.extra ? `${b.extra === 'wd' ? 'Wide' : 'No ball'} from ${b.bowler}.`
  : b.bat === 6 ? `${b.batter} launches ${b.bowler} for six!`
  : b.bat === 4 ? `${b.batter} finds the boundary off ${b.bowler}.`
  : b.bat === 0 ? `Dot ball. ${b.bowler} keeps ${b.batter} quiet.` : `${b.batter} takes ${b.bat} off ${b.bowler}.`;
