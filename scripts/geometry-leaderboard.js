#!/usr/bin/env node
/* Live-DOM checks for the public LEADERBOARD (main menu), at a real
   390x844 phone viewport:
   - the LEADERBOARD button sits on the main menu for a NON-admin
     account (the admin ACTIVE USERS button stays hidden for them);
   - tapping it sends a fresh {t:'leaderboard'} fetch every time
     (no cached board);
   - the panel renders the server rows: gold/silver/bronze medals for
     positions 1-3, plain numbers for 4-10, with screen name, username
     and rank columns;
   - an empty board renders "No games recorded yet this month.";
   - CLOSE returns to the main menu.
   Run: node scripts/geometry-leaderboard.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('/home/hatch/workspace/dev-tools/node_modules/playwright');

const PUB = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(PUB, p);
  if (!f.startsWith(PUB) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

const ROWS = [
  { pos: 1, screenName: 'Echo', username: 'ECHO01', rank: 80 },
  { pos: 2, screenName: 'Delta', username: 'DELTA1', rank: 50 },
  { pos: 3, screenName: 'Charlie', username: 'CHARL1', rank: 50 },
  { pos: 4, screenName: 'Bravo', username: 'BRAVO1', rank: 50 },
  { pos: 5, screenName: 'Alpha', username: 'ALPHA1', rank: 50 },
  { pos: 6, screenName: 'Golf', username: 'GOLF01', rank: 20 },
  { pos: 7, screenName: 'Hotel', username: 'HOTEL1', rank: 20 },
  { pos: 8, screenName: 'Fill10', username: 'FILL10', rank: 10 },
  { pos: 9, screenName: 'Fill09', username: 'FILL09', rank: 9 },
  { pos: 10, screenName: 'Fill08', username: 'FILL08', rank: 8 },
];

(async () => {
  await new Promise(res => server.listen(8996, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto('http://127.0.0.1:8996/', { waitUntil: 'load' });
  await page.waitForTimeout(600);

  /* a signed-in NON-admin account on the main menu */
  await page.evaluate(() => {
    acct = { username: 'DOMUSER1', screenName: 'Dommy', rank: 5, isAdmin: false,
      stats: { single: { games: 0, first: 0, second: 0, third: 0, fourth: 0, lifetimePoints: 0, lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0 },
               multi: { games: 0, first: 0, second: 0, third: 0, fourth: 0, lifetimePoints: 0, lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0 } } };
    show('scr-menu');
    refreshAdminBtn();
    window.__sent = [];
    const orig = window.send;
    window.send = o => { window.__sent.push(o); orig(o); };
  });
  const menu = await page.evaluate(() => {
    const vis = el => { if (!el) return false; const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).display !== 'none'; };
    return {
      lb: vis(document.getElementById('btnLeaderboard')),
      lbText: document.getElementById('btnLeaderboard').textContent.trim(),
      admin: vis(document.getElementById('btnAdminUsers')),
      adminLb: vis(document.getElementById('btnAdminLeaderboard')),
      menuOn: document.getElementById('scr-menu').classList.contains('on'),
    };
  });
  check('LEADERBOARD button is visible on the main menu for a non-admin account', menu.lb && menu.menuOn, menu.lbText);
  check('the admin ACTIVE USERS button stays hidden for a non-admin', !menu.admin);
  check('the ADMIN LEADERBOARD button stays hidden for a non-admin', !menu.adminLb);

  /* tapping it fetches the board fresh */
  await page.click('#btnLeaderboard');
  await page.waitForTimeout(100);
  const sent1 = await page.evaluate(() => window.__sent.filter(o => o.t === 'leaderboard').length);
  check('tapping LEADERBOARD sends a leaderboard fetch', sent1 === 1, 'sent=' + sent1);

  /* the server answers: panel renders medals + columns */
  await page.evaluate(rows => handle({ t: 'leaderboard', rows }), ROWS);
  await page.waitForTimeout(100);
  const panel = await page.evaluate(() => {
    const body = document.getElementById('leaderboardBody');
    const trs = [...body.querySelectorAll('table.scores tr')];
    return {
      on: document.getElementById('ovlLeaderboard').classList.contains('on'),
      header: trs.length ? [...trs[0].querySelectorAll('th')].map(th => th.textContent.trim()) : [],
      rows: trs.slice(1).map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent.trim())),
    };
  });
  check('the leaderboard panel opens', panel.on);
  check('columns are #, Screen name, Username, Rank',
    JSON.stringify(panel.header) === JSON.stringify(['#', 'Screen name', 'Username', 'Rank']), panel.header.join('|'));
  check('10 rows render', panel.rows.length === 10, 'rows=' + panel.rows.length);
  check('positions 1-3 show the gold/silver/bronze medals',
    panel.rows[0][0] === '🥇' && panel.rows[1][0] === '🥈' && panel.rows[2][0] === '🥉',
    panel.rows.slice(0, 3).map(r => r[0]).join(' '));
  check('positions 4-10 show plain numbers',
    panel.rows.slice(3).every((r, i) => r[0] === String(i + 4)), panel.rows.slice(3).map(r => r[0]).join(','));
  check('rows carry screen name, username and rank',
    JSON.stringify(panel.rows[0]) === JSON.stringify(['🥇', 'Echo', 'ECHO01', '80']) &&
    JSON.stringify(panel.rows[9]) === JSON.stringify(['10', 'Fill08', 'FILL08', '8']),
    JSON.stringify(panel.rows[0]) + ' / ' + JSON.stringify(panel.rows[9]));

  /* close returns to the menu; reopening fetches AGAIN (no stale cache) */
  await page.click('#btnCloseLeaderboard');
  await page.waitForTimeout(100);
  const closed = await page.evaluate(() => !document.getElementById('ovlLeaderboard').classList.contains('on') &&
    document.getElementById('scr-menu').classList.contains('on'));
  check('CLOSE dismisses the panel back at the main menu', closed);
  await page.click('#btnLeaderboard');
  await page.waitForTimeout(100);
  const sent2 = await page.evaluate(() => window.__sent.filter(o => o.t === 'leaderboard').length);
  check('reopening fetches fresh data (a second request goes out)', sent2 === 2, 'sent=' + sent2);

  /* empty board */
  await page.evaluate(() => handle({ t: 'leaderboard', rows: [] }));
  await page.waitForTimeout(100);
  const empty = await page.evaluate(() => ({
    on: document.getElementById('ovlLeaderboard').classList.contains('on'),
    text: document.getElementById('leaderboardBody').textContent.trim(),
    tables: document.querySelectorAll('#leaderboardBody table').length,
  }));
  check('an empty board shows "No games recorded yet this month." with no table',
    empty.on && empty.text === 'No games recorded yet this month.' && empty.tables === 0, empty.text);
  await page.click('#btnCloseLeaderboard');

  /* ===== the ADMIN leaderboard: separate button, separate panel ===== */
  await page.evaluate(() => {
    acct = { ...acct, username: 'BOSSADMIN', screenName: 'BossMan', isAdmin: true };
    window.__sent = [];
    refreshAdminBtn();
  });
  const admMenu = await page.evaluate(() => {
    const vis = el => { if (!el) return false; const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).display !== 'none'; };
    return {
      users: vis(document.getElementById('btnAdminUsers')),
      lb: vis(document.getElementById('btnAdminLeaderboard')),
      lbText: document.getElementById('btnAdminLeaderboard').textContent.trim(),
      pub: vis(document.getElementById('btnLeaderboard')),
    };
  });
  check('an admin sees BOTH admin buttons plus the public LEADERBOARD', admMenu.users && admMenu.lb && admMenu.pub, admMenu.lbText);
  await page.click('#btnAdminLeaderboard');
  await page.waitForTimeout(100);
  const admSent = await page.evaluate(() => window.__sent.filter(o => o.t === 'adminLeaderboard').length);
  check('tapping ADMIN LEADERBOARD sends an adminLeaderboard fetch', admSent === 1, 'sent=' + admSent);
  const ADMIN_ROWS = ROWS.map((r, i) => ({ ...r, first: 12 - i, second: i, points: 100 * (i + 1), games: 20 - i }))
    .concat([
      { pos: 11, screenName: 'Fill07', username: 'FILL07', rank: 7, first: 0, second: 0, points: 999, games: 1 },
      { pos: 12, screenName: 'Fill06', username: 'FILL06', rank: 6, first: 0, second: 0, points: 999, games: 1 },
    ]);
  await page.evaluate(rows => handle({ t: 'adminLeaderboard', rows }), ADMIN_ROWS);
  await page.waitForTimeout(100);
  const admPanel = await page.evaluate(() => {
    const body = document.getElementById('adminLbBody');
    const trs = [...body.querySelectorAll('table.scores tr')];
    return {
      on: document.getElementById('ovlAdminLeaderboard').classList.contains('on'),
      pubOn: document.getElementById('ovlLeaderboard').classList.contains('on'),
      header: trs.length ? [...trs[0].querySelectorAll('th')].map(th => th.textContent.trim()) : [],
      rows: trs.slice(1).map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent.trim())),
    };
  });
  check('the ADMIN leaderboard opens its OWN panel (the public panel stays closed)', admPanel.on && !admPanel.pubOn);
  check('admin columns add the tie-break inputs (1st, 2nd, Points, Games)',
    JSON.stringify(admPanel.header) === JSON.stringify(['#', 'Screen name', 'Username', 'Rank', '1st', '2nd', 'Points', 'Games']),
    admPanel.header.join('|'));
  check('the admin list is UNCAPPED: all 12 rows render', admPanel.rows.length === 12, 'rows=' + admPanel.rows.length);
  check('admin rows carry medals, identity, rank and the audit numbers',
    JSON.stringify(admPanel.rows[0]) === JSON.stringify(['🥇', 'Echo', 'ECHO01', '80', '12', '0', '100', '20']) &&
    JSON.stringify(admPanel.rows[11]) === JSON.stringify(['12', 'Fill06', 'FILL06', '6', '0', '0', '999', '1']),
    JSON.stringify(admPanel.rows[0]) + ' / ' + JSON.stringify(admPanel.rows[11]));
  await page.click('#btnCloseAdminLb');
  await page.waitForTimeout(100);
  const admClosed = await page.evaluate(() => !document.getElementById('ovlAdminLeaderboard').classList.contains('on'));
  check('CLOSE dismisses the admin panel', admClosed);

  /* the ACTIVE USERS panel is untouched: still its own overlay + table */
  await page.evaluate(() => renderAdminUsers({ total: 1, users: [{ username: 'ECHO01', screenName: 'Echo', rank: 80, inGame: true }] }));
  await page.waitForTimeout(100);
  const au = await page.evaluate(() => ({
    on: document.getElementById('ovlAdmin').classList.contains('on'),
    hasSetRank: document.getElementById('adminBody').textContent.includes('Set rank'),
    hasInGame: document.getElementById('adminBody').textContent.includes('IN GAME'),
    lbOn: document.getElementById('ovlAdminLeaderboard').classList.contains('on'),
  }));
  check('ACTIVE USERS panel is unchanged (own overlay, Set rank + IN GAME intact, no leaderboard bleed)',
    au.on && au.hasSetRank && au.hasInGame && !au.lbOn);
  await page.click('#btnCloseAdmin');

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(err => { console.error('geometry-leaderboard crashed:', err); process.exit(1); });
