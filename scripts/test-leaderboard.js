#!/usr/bin/env node
/* Automated checks for the public LEADERBOARD (main-menu button for
   EVERY player; the admin ACTIVE USERS list stays admin-only):
   - the server computes the top 10 from the accounts/records store and
     sends ONLY those rows (pos, screen name, username, rank) — never
     the full user list, never tokens or stats;
   - eligibility: at least one completed recorded game (single +
     multiplayer records combined, the same basis as the rank score);
     a zero-game account never appears, however high its rank value;
   - ordering is the user's chain: rank desc, then most 1st-place
     finishes, then most 2nd-place finishes, then LEAST lifetime
     points, then most games played, then earliest registration;
   - any signed-in account (admin or not) may fetch it; a signed-out
     socket is refused.
   Scenario 4 covers the separate ADMIN leaderboard: the full
   uncapped ranked list with the tie-break inputs, gated to admins
   exactly like ACTIVE USERS (which is verified unchanged).
   Run: node scripts/test-leaderboard.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));

const root = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const htmlSrc = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* ---- source assertions ---- */
check('server computes the board in leaderboardRows()', serverSrc.includes('function leaderboardRows()'));
check('leaderboard request is handled for signed-in accounts',
  serverSrc.includes("if (m.t === 'leaderboard') { send(ws, { t: 'leaderboard', rows: leaderboardRows() }); return; }"));
check('the leaderboard handler is NOT admin-gated (no isAdmin in its block)',
  !/m\.t === 'leaderboard'[^}]*isAdmin/.test(serverSrc));
check('rows expose only pos/screenName/username/rank',
  serverSrc.includes(".map((r, i) => ({ pos: i + 1, screenName: r.screenName, username: r.username, rank: r.rank }))"));
check('client has the LEADERBOARD menu button', htmlSrc.includes('id="btnLeaderboard"') && htmlSrc.includes('🏆 LEADERBOARD'));
check('client renders the leaderboard response', htmlSrc.includes("if (m.t === 'leaderboard') { renderLeaderboard(m); }"));
check('client has the empty-state line', htmlSrc.includes('No games recorded yet this month.'));
/* ---- admin leaderboard source assertions ---- */
check('server computes the admin board in adminLeaderboardRows()', serverSrc.includes('function adminLeaderboardRows()'));
check('admin leaderboard is gated by the same isAdmin check as the users list',
  serverSrc.includes("if (m.t === 'adminLeaderboard')") && serverSrc.includes("if (!isAdmin(acct)) { send(ws, { t: 'error', msg: 'Admin only.' }); return; }\n    send(ws, { t: 'adminLeaderboard', rows: adminLeaderboardRows() });"));
check('admin rows carry the tie-break inputs (first/second/points/games)',
  serverSrc.includes('first: r.first, second: r.second, points: r.points, games: r.games'));
check('client has a separate ADMIN LEADERBOARD button + panel',
  htmlSrc.includes('id="btnAdminLeaderboard"') && htmlSrc.includes('🏆 ADMIN LEADERBOARD') && htmlSrc.includes('id="ovlAdminLeaderboard"'));
check('client renders the admin leaderboard response', htmlSrc.includes("if (m.t === 'adminLeaderboard') { renderAdminLeaderboard(m); }"));

/* ---- harness ---- */
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function waitHttp(port, tries) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch('http://127.0.0.1:' + port + '/healthz'); if (r.ok) return true; } catch (e) {}
    await sleep(150);
  }
  return false;
}
class Client {
  constructor(port) {
    this.ws = new WebSocket('ws://127.0.0.1:' + port);
    this.msgs = [];
    this.waiters = [];
    this.ws.on('message', d => {
      let m; try { m = JSON.parse(d); } catch (e) { return; }
      this.msgs.push(m);
      this.waiters = this.waiters.filter(w => !w(m));
    });
  }
  open() { return new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  waitFor(pred, ms, label) {
    const hit = this.msgs.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error('timeout: ' + label)), ms || 7000);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(to); res(m); return true; } return false; });
    });
  }
  close() { try { this.ws.close(); } catch (e) {} }
}
const st = (games, first, second, points) => ({
  games, first, second, third: 0, fourth: 0, lifetimePoints: points,
  lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0,
});
const Z = () => st(0, 0, 0, 0);
function seedStore(accounts) {
  const store = { accounts: {}, tokens: {} };
  for (const a of accounts) {
    store.accounts[a.username] = a;
    store.tokens[a.token] = a.username;
  }
  return store;
}
function mkAcct(username, screenName, rank, single, multi, createdAt) {
  // Since the 2026-12-28 monthly reset, the leaderboards sort by the
  // MONTHLY tally — seed it as the sum of the two lifetime buckets
  // (these fixture accounts "played this month") with the current
  // Boise month key, exactly as endGame would have recorded them.
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Boise', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const monthKey = parts.find(p => p.type === 'year').value + '-' + parts.find(p => p.type === 'month').value;
  const monthly = { games: 0, first: 0, second: 0, third: 0, fourth: 0, lifetimePoints: 0, lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0 };
  for (const b of [single, multi]) for (const k of ['games', 'first', 'second', 'third', 'fourth', 'lifetimePoints', 'jokersUsed']) monthly[k] += (b && b[k]) || 0;
  return { username, screenName, token: 'tok-' + username, rank, createdAt, stats: { single, multi }, monthly, monthKey };
}
async function runScenario(accounts, fn, label, extraEnv) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-lb-'));
  fs.writeFileSync(path.join(dataDir, 'store.json'), JSON.stringify(seedStore(accounts)));
  const port = 9400 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ...(extraEnv || {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  try {
    check(label + ': server boots', await waitHttp(port, 40), log.slice(-200));
    await fn(port);
  } catch (e) {
    check(label + ': run completed (' + e.message + ')', false, log.slice(-300));
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
async function fetchBoard(port, token) {
  const c = new Client(port); await c.open();
  c.send({ t: 'auth', token });
  await c.waitFor(m => m.t === 'authed', 7000, 'authed');
  c.send({ t: 'leaderboard' });
  const msg = await c.waitFor(m => m.t === 'leaderboard', 7000, 'leaderboard');
  c.close();
  return msg;
}

(async () => {
  /* ===== Scenario 1: ordering chain, eligibility, top-10 cutoff ===== */
  const accounts = [
    mkAcct('ECHO01', 'Echo', 80, st(5, 2, 1, 400), Z(), 1000),
    // Delta's finishes are SPLIT across single + multi: combined
    // games 12, first 5, second 4, points 300 — pos 2 only if the
    // server combines both record books.
    mkAcct('DELTA1', 'Delta', 50, st(8, 2, 2, 100), st(4, 3, 2, 200), 2000),
    mkAcct('CHARL1', 'Charlie', 50, st(12, 5, 4, 900), Z(), 3000),
    mkAcct('BRAVO1', 'Bravo', 50, st(9, 5, 0, 100), Z(), 4000),
    mkAcct('ALPHA1', 'Alpha', 50, st(10, 3, 9, 50), Z(), 5000),
    mkAcct('GOLF01', 'Golf', 20, st(6, 1, 1, 500), Z(), 6000),
    mkAcct('HOTEL1', 'Hotel', 20, st(3, 1, 1, 500), Z(), 500), // earlier registration, fewer games
    mkAcct('FILL10', 'Fill10', 10, st(1, 0, 0, 999), Z(), 7000),
    mkAcct('FILL09', 'Fill09', 9, st(1, 0, 0, 999), Z(), 8000),
    mkAcct('FILL08', 'Fill08', 8, st(1, 0, 0, 999), Z(), 9000),
    mkAcct('FILL07', 'Fill07', 7, st(1, 0, 0, 999), Z(), 10000),
    mkAcct('FILL06', 'Fill06', 6, st(1, 0, 0, 999), Z(), 11000),
    mkAcct('FOXTROT', 'Foxtrot', 99, Z(), Z(), 12000), // highest rank value, ZERO games
  ];
  await runScenario(accounts, async port => {
    // a signed-out socket is refused
    const anon = new Client(port); await anon.open();
    anon.send({ t: 'leaderboard' });
    const refused = await anon.waitFor(m => m.t === 'error', 7000, 'anon refused');
    check('(g) a signed-out fetch is refused', refused.msg === 'Not signed in.', refused.msg);
    anon.close();

    // the requester is Foxtrot: non-admin AND zero-game — still served
    const msg = await fetchBoard(port, 'tok-FOXTROT');
    const rows = msg.rows;
    const names = rows.map(r => r.username);
    check('(f) 12 eligible accounts -> exactly 10 rows', rows.length === 10, 'rows=' + rows.length);
    check('positions are 1..10 in order', rows.every((r, i) => r.pos === i + 1), rows.map(r => r.pos).join(','));
    check('(a) distinct ranks sort by rank: Echo (80) is #1', names[0] === 'ECHO01', names.join(','));
    check('(d) tie rank+1sts+2nds -> FEWER lifetime points wins: Delta (300) over Charlie (900)',
      names[1] === 'DELTA1' && names[2] === 'CHARL1', names.slice(0, 5).join(','));
    check('split single+multi records combine (Delta combined first=5, second=4)',
      rows[1].username === 'DELTA1');
    check('(c) tie rank+1sts -> most 2nds wins: Charlie (4) over Bravo (0), despite Bravo\'s fewer points',
      names.indexOf('CHARL1') < names.indexOf('BRAVO1'));
    check('(b) tie on rank -> most 1sts wins: Alpha (3 firsts) is last of the rank-50 group despite most 2nds + fewest points',
      names[3] === 'BRAVO1' && names[4] === 'ALPHA1', names.slice(0, 6).join(','));
    check('fallback: tie through points -> most games played wins: Golf (6) over Hotel (3), despite Hotel registering earlier',
      names[5] === 'GOLF01' && names[6] === 'HOTEL1', names.slice(5, 8).join(','));
    check('(e) a zero-game account with rank 99 never appears', !names.includes('FOXTROT'));
    check('(f) the cutoff drops the 11th/12th eligible accounts', !names.includes('FILL07') && !names.includes('FILL06'));
    check('(g) rows carry ONLY pos/screenName/username/rank',
      rows.every(r => JSON.stringify(Object.keys(r).sort()) === '["pos","rank","screenName","username"]'),
      JSON.stringify(rows[0]));
    check('(g) the response leaks no other account data (no tokens, no stats, no cut-off usernames)',
      !/token|lifetimePoints|FILL07|FOXTROT/.test(JSON.stringify(msg)));
    check('row values match the store (Echo: screen name + rank)',
      rows[0].screenName === 'Echo' && rows[0].rank === 80);
  }, 'scenario 1 (ordering)');

  /* ===== Scenario 2: final fallback — earliest registration ===== */
  await runScenario([
    mkAcct('KILO01', 'Kilo', 10, st(2, 0, 0, 100), Z(), 9000),
    mkAcct('LIMA01', 'Lima', 10, st(2, 0, 0, 100), Z(), 1000),
  ], async port => {
    const msg = await fetchBoard(port, 'tok-KILO01');
    check('identical through games -> earliest registration first (Lima before Kilo)',
      msg.rows.length === 2 && msg.rows[0].username === 'LIMA01' && msg.rows[1].username === 'KILO01',
      msg.rows.map(r => r.username).join(','));
  }, 'scenario 2 (registration fallback)');

  /* ===== Scenario 3: nobody qualifies -> empty board ===== */
  await runScenario([
    mkAcct('ZERO01', 'Zero', 55, Z(), Z(), 1000),
    mkAcct('ZERO02', 'Zed', 12, Z(), Z(), 2000),
  ], async port => {
    const msg = await fetchBoard(port, 'tok-ZERO01');
    check('no eligible accounts -> rows is an empty array', Array.isArray(msg.rows) && msg.rows.length === 0,
      JSON.stringify(msg.rows));
  }, 'scenario 3 (empty board)');

  /* ===== Scenario 4: the ADMIN leaderboard (full list, admins only) ===== */
  const adminAcct = mkAcct('BOSSADMIN', 'BossMan', 0, Z(), Z(), 100);
  await runScenario([...accounts, adminAcct], async port => {
    // a non-admin is refused the admin board
    const pleb = new Client(port); await pleb.open();
    pleb.send({ t: 'auth', token: 'tok-FOXTROT' });
    await pleb.waitFor(m => m.t === 'authed', 7000, 'pleb authed');
    pleb.send({ t: 'adminLeaderboard' });
    const refused = await pleb.waitFor(m => m.t === 'error', 7000, 'non-admin refused');
    check('admin board: a non-admin fetch is refused', refused.msg === 'Admin only.', refused.msg);
    check('admin board: the refusal carries no rows', !('rows' in refused));
    pleb.close();

    // the admin gets the FULL uncapped list in the same order
    const adm = new Client(port); await adm.open();
    adm.send({ t: 'auth', token: 'tok-BOSSADMIN' });
    await adm.waitFor(m => m.t === 'authed', 7000, 'admin authed');
    adm.send({ t: 'adminLeaderboard' });
    const msg = await adm.waitFor(m => m.t === 'adminLeaderboard', 7000, 'admin board');
    const names = msg.rows.map(r => r.username);
    check('admin board: all 12 eligible accounts are listed (no top-10 cap)', msg.rows.length === 12, 'rows=' + msg.rows.length);
    check('admin board: order matches the public chain for the first 10',
      JSON.stringify(names.slice(0, 10)) === JSON.stringify(['ECHO01', 'DELTA1', 'CHARL1', 'BRAVO1', 'ALPHA1', 'GOLF01', 'HOTEL1', 'FILL10', 'FILL09', 'FILL08']),
      names.join(','));
    check('admin board: the cut-off accounts appear at 11 and 12', names[10] === 'FILL07' && names[11] === 'FILL06');
    check('admin board: positions run 1..12', msg.rows.every((r, i) => r.pos === i + 1));
    check('admin board: rows carry the tie-break inputs',
      msg.rows.every(r => Number.isInteger(r.first) && Number.isInteger(r.second) && Number.isInteger(r.points) && Number.isInteger(r.games)),
      JSON.stringify(msg.rows[1]));
    const delta = msg.rows.find(r => r.username === 'DELTA1');
    check('admin board: tie-break values are the combined single+multi numbers (Delta: 5 1sts, 4 2nds, 300 pts, 12 games)',
      delta.first === 5 && delta.second === 4 && delta.points === 300 && delta.games === 12, JSON.stringify(delta));
    check('admin board: the zero-game admin himself is not listed', !names.includes('BOSSADMIN'));

    // the ACTIVE USERS panel data path is unchanged
    adm.send({ t: 'adminUsers' });
    const users = await adm.waitFor(m => m.t === 'adminUsers', 7000, 'users list');
    check('ACTIVE USERS is unchanged (total + username/screenName/rank/inGame rows)',
      users.total === accounts.length + 1 && users.users.every(u => 'username' in u && 'screenName' in u && 'rank' in u && 'inGame' in u) &&
      users.users.some(u => u.username === 'FOXTROT'),
      'total=' + users.total);
    adm.close();
  }, 'scenario 4 (admin board)', { ADMIN_USERNAME: 'BOSSADMIN' });

  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})();
