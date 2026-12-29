/* Monthly leaderboard reset (Kyle, 2026-12-28): on the 1st of each
   month at midnight America/Boise, every rank returns to 0 and the
   monthly tally starts fresh; lifetime records are untouched.
   Extracts the REAL functions from server.js with a fake store and
   checks the Boise month boundary, first-run adoption, the due
   reset, idempotence, the lazy per-account rollover, the shared
   stats recorder, and that the leaderboard sorts by the month. */
'use strict';
const fs = require('fs');
const serverSrc = fs.readFileSync(__dirname + '/../server.js', 'utf8');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log('PASS — ' + name + (detail ? '  [' + detail + ']' : ''));
  else { failures++; console.log('FAIL — ' + name + (detail ? '  [' + detail + ']' : '')); }
}
function sliceBetween(src, startSig, endSig, label) {
  const a = src.indexOf(startSig);
  if (a < 0) { console.error('FAIL: ' + label + ' start not found'); process.exit(1); }
  const b = src.indexOf(endSig, a + startSig.length);
  if (b < 0) { console.error('FAIL: ' + label + ' end not found'); process.exit(1); }
  return src.slice(a, b);
}

const statsBlock = sliceBetween(serverSrc, 'function newStats', 'function createAccount', 'newStats');
const lbBlock = sliceBetween(serverSrc, 'function leaderboardSorted', '/* ---------------- Cards', 'leaderboardSorted');
const resetBlock = sliceBetween(serverSrc, 'function currentMonthKey', 'function endGame', 'reset block');
const prelude = `
  let store = { accounts: {}, tokens: {} };
  let saveCount = 0;
  function saveStore() { saveCount++; }
`;
const api = new Function(prelude + statsBlock + lbBlock + resetBlock + `
  return { currentMonthKey, ensureMonthly, monthlyResetIfDue, applyGameStats, leaderboardSorted, monthlyBackfillOnce, combinedStats,
           setStore: (s) => { store = s; }, getStore: () => store, saves: () => saveCount };
`)();
const { currentMonthKey, ensureMonthly, monthlyResetIfDue, applyGameStats, leaderboardSorted } = api;

const emptyStats = () => ({ games: 0, first: 0, second: 0, third: 0, fourth: 0, lifetimePoints: 0, lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0 });
const playedStats = (games, first, points) => { const s = emptyStats(); s.games = games; s.first = first; s.lifetimePoints = points; return s; };
const mkAcct = (username, rank, lifetime, monthly, monthKey) => ({ username, screenName: username, token: 't-' + username, rank, createdAt: 1000, stats: { single: lifetime, multi: emptyStats() }, monthly, monthKey });

/* ---- the Boise month boundary ---- */
{
  check('month key: Dec 28 evening in Boise is 2026-12', currentMonthKey(new Date('2026-12-28T19:53:00-07:00')) === '2026-12');
  check('month key: 11:30 PM Boise on Dec 31 is STILL December (UTC already flipped)', currentMonthKey(new Date('2026-12-31T23:30:00-07:00')) === '2026-12');
  check('month key: 12:30 AM Boise on Jan 1 is 2027-01', currentMonthKey(new Date('2027-01-01T00:30:00-07:00')) === '2027-01');
}

/* ---- first run: adopt the month, reset nothing ---- */
{
  const a = mkAcct('AAA', 42, playedStats(9, 4, 300), playedStats(9, 4, 300), currentMonthKey());
  api.setStore({ accounts: { AAA: a }, tokens: {} });
  const did = monthlyResetIfDue();
  check('first run: no reset performed', did === false);
  check('first run: the marker adopts the current month', api.getStore().leaderboardMonth === currentMonthKey());
  check('first run: ranks are untouched', a.rank === 42);
}

/* ---- the due reset ---- */
{
  const lifeA = playedStats(20, 9, 800);
  const a = mkAcct('AAA', 57, lifeA, playedStats(6, 3, 200), '2020-01');
  const b = mkAcct('BBB', 12, playedStats(3, 0, 150), playedStats(3, 0, 150), '2020-01');
  api.setStore({ accounts: { AAA: a, BBB: b }, tokens: {}, leaderboardMonth: '2020-01' });
  const did = monthlyResetIfDue();
  check('due reset: performed', did === true);
  check('due reset: every rank back to 0', a.rank === 0 && b.rank === 0);
  check('due reset: monthly tallies zeroed', a.monthly.games === 0 && b.monthly.games === 0 && a.monthly.lifetimePoints === 0);
  check('due reset: month keys updated', a.monthKey === currentMonthKey() && b.monthKey === currentMonthKey());
  check('due reset: LIFETIME records untouched', a.stats.single.games === 20 && a.stats.single.first === 9 && a.stats.single.lifetimePoints === 800);
  check('due reset: marker advanced', api.getStore().leaderboardMonth === currentMonthKey());
  a.rank = 5;
  check('due reset: a second call in the same month is a no-op', monthlyResetIfDue() === false && a.rank === 5);
}

/* ---- lazy per-account rollover ---- */
{
  const cur = mkAcct('CUR', 9, playedStats(2, 1, 90), playedStats(2, 1, 90), currentMonthKey());
  ensureMonthly(cur);
  check('lazy: a current-month account keeps its tally', cur.monthly.games === 2);
  const stale = mkAcct('OLD', 9, playedStats(2, 1, 90), playedStats(7, 2, 300), '2020-01');
  ensureMonthly(stale);
  check('lazy: a stale account is zeroed on sight', stale.monthly.games === 0 && stale.monthKey === currentMonthKey());
  const bare = { username: 'NEW', rank: 0, stats: { single: emptyStats(), multi: emptyStats() } };
  ensureMonthly(bare);
  check('lazy: an account with no monthly bucket gets one', !!bare.monthly && bare.monthly.games === 0);
}

/* ---- the shared stats recorder ---- */
{
  const st = emptyStats();
  applyGameStats(st, 1, 120, [30, 0, 45, 10, 5, 20, 10], 2);
  check('recorder: a 1st-place game lands whole', st.games === 1 && st.first === 1 && st.lifetimePoints === 120 && st.lowestGame === 120 && st.highestRound === 45 && st.jokersUsed === 2, JSON.stringify(st));
  applyGameStats(st, 3, 200, [10, 10, 10, 10, 10, 10, 10], 0);
  check('recorder: a second game accumulates', st.games === 2 && st.third === 1 && st.lifetimePoints === 320 && st.lowestGame === 120 && st.highestGame === 200);
}

/* ---- the leaderboard reads the month, not the lifetime ---- */
{
  const veteran = mkAcct('VET', 90, playedStats(50, 30, 900), emptyStats(), currentMonthKey()); // huge lifetime, silent this month
  const hot = mkAcct('HOT', 4, playedStats(2, 1, 100), playedStats(2, 1, 100), currentMonthKey());
  api.setStore({ accounts: { VET: veteran, HOT: hot }, tokens: {}, leaderboardMonth: currentMonthKey() });
  const rows = leaderboardSorted();
  check('board: a player with no games THIS month is not listed, whatever their lifetime says', rows.length === 1 && rows[0].username === 'HOT', JSON.stringify(rows.map(r => r.username)));
  check('board: the listed row carries this month\'s numbers', rows[0].games === 2 && rows[0].first === 1 && rows[0].points === 100);
}

/* ---- the one-time December backfill (v39 migration fix) ---- */
{
  const life = { username: 'OLD', screenName: 'OLD', token: 't-OLD', rank: 33, createdAt: 1000,
    stats: { single: playedStats(11, 5, 400), multi: playedStats(4, 1, 150) } };
  api.setStore({ accounts: { OLD: life }, tokens: {}, leaderboardMonth: currentMonthKey() });
  api.monthlyBackfillOnce();
  check('backfill: monthly seeded from single+multi lifetime', life.monthly.games === 15 && life.monthly.first === 6 && life.monthly.lifetimePoints === 550, JSON.stringify(life.monthly));
  check('backfill: month key and one-time flag set', life.monthKey === '2026-12' && api.getStore().monthlyBackfillV1 === true);
  check('backfill: rank untouched (the reset did NOT fire early)', life.rank === 33);
  life.monthly.games = 99;
  api.monthlyBackfillOnce();
  check('backfill: runs exactly once', life.monthly.games === 99);
  life.monthly = playedStats(15, 6, 550); // restore sane numbers for the board check
  const rows = leaderboardSorted();
  check('backfill: the account is back on the board', rows.length === 1 && rows[0].username === 'OLD' && rows[0].rank === 33, JSON.stringify(rows));
}

console.log(failures ? failures + ' FAILURE(S)' : 'ALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
