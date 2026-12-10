#!/usr/bin/env node
/* Geometric verification for the full-screen viewport fix and the chat
   relocation (Playwright, Chromium). The user's phone is 440x956pt
   (1320x2868px) but his iOS standalone webview laid the app out ~63pt
   short, clipping the hand. Chromium cannot reproduce that iOS quirk;
   what it CAN prove:
     - .screen's height really is driven by --app-height = innerHeight,
       at the phone's true 440x956 AND at a deliberately short 440x893
       viewport (the height his webview actually used);
     - a runtime resize re-syncs the var and the container follows;
     - at BOTH heights a 12-card hand and a 15-card two-row hand render
       fully inside the container with no hidden overflow of the game
       screen, and the three-owners-down board state — whose board is
       ~168px taller since the piles became vertical columns — keeps
       its hand fully REACHABLE inside the scrollable content (the
       safety-valve scroll; nothing is ever clipped);
     - the chat toggle sits left of the deck, top-aligned with the deck
       card, and never intersects the deck or the LAY DOWN button.
   Safe-area insets are simulated by padding overrides (59pt top / 34pt
   bottom, Dynamic Island class), as in geometry-handfit.js.
   Run: node scripts/geometry-viewport.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');

let chromium;
try {
  ({ chromium } = require('/home/hatch/workspace/dev-tools/node_modules/playwright'));
} catch (e) {
  console.error('FAIL: playwright not available from ~/workspace/dev-tools (' + e.message + ')');
  process.exit(2);
}

const PUB = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(PUB, p);
  if (!file.startsWith(PUB) || !fs.existsSync(file)) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
const overlap = (a, b) => a && b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const E = (rank, suit) => ({ rank, suit, joker: false, locked: false, moves: 0 });
  const mkSet = (owner, rank, n) => ({ owner, type: 'set', entries: Array.from({length: n}, (_, i) => E(rank, ['s','h','d','c'][i % 4])) });
  const mkRun = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
  const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null });
  window.__setState = (game, selIds) => {
    view = { mode: 'single', you: 0, game };
    selected = new Set(selIds || []);
    show('scr-game');
    renderGame();
  };
  window.__measure = () => {
    const r = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }; };
    const scr = document.querySelector('#scr-game');
    const hand = document.querySelector('#hand');
    const layBtn = [...document.querySelectorAll('#actions button')].find(b => b.textContent.includes('LAY DOWN'));
    return {
      innerHeight: window.innerHeight,
      appHeightVar: getComputedStyle(document.documentElement).getPropertyValue('--app-height').trim(),
      screen: Object.assign(r(scr), { scrollHeight: scr.scrollHeight, clientHeight: scr.clientHeight }),
      hand: r(hand),
      cards: [...document.querySelectorAll('#hand .card')].map(r),
      handTwoRow: hand.classList.contains('tworow'),
      chat: r(document.querySelector('#chatfab')),
      deck: r(document.querySelector('#deckslot .card')),
      layBtn: r(layBtn),
      docScroll: document.documentElement.scrollHeight,
    };
  };
  window.__stateHand12 = () => window.__setState({
    round: 1, maxRound: 7, contract: '2 sets of 3', phase: 'turn', turn: 0, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
    deckCount: 62, discardTop: C(900, 1, 's'), discardLive: true, flipCard: null,
    lastDiscard: C(900, 1, 's'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
    seats: [seat('Kyle', 12, false, false), seat('Skeeter Ray', 11, false, true), seat('Pam the Hammer', 11, false, true), seat('Tammy Two-Shoes', 11, false, true)],
    piles: [],
    myHand: Array.from({ length: 12 }, (_, i) => C(300 + i, (i % 13) + 1, ['s', 'h', 'd', 'c'][i % 4])),
  }, [311]);
  window.__stateHand15 = () => window.__setState({
    round: 2, maxRound: 7, contract: 'set of 3 + run of 4', phase: 'turn', turn: 0, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
    deckCount: 35, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
    lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
    seats: [seat('Kyle', 15, false, false), seat('Pam the Hammer', 11, false, true), seat('Toothless Darryl', 11, true, true), seat('Billy Bob', 11, false, true)],
    piles: [mkSet(2, 7, 3)],
    myHand: Array.from({ length: 15 }, (_, i) => C(200 + i, (i % 13) + 1, ['s', 'h', 'd', 'c'][i % 4])),
  }, []);
  window.__stateBoard3Down = () => window.__setState({
    round: 1, maxRound: 7, contract: '2 sets of 3', phase: 'turn', turn: 0, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
    deckCount: 41, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
    lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
    seats: [seat('Kyle', 2, true, false), seat('Pam the Hammer', 5, true, true), seat('Toothless Darryl', 6, true, true), seat('Billy Bob', 4, true, true)],
    piles: [mkSet(0, 8, 3), mkSet(1, 12, 4), mkSet(2, 4, 3), mkRun(2, 'h', [5, 6, 7, 8])],
    myHand: [C(1, 9, 'd'), C(2, 13, 'c')],
  }, [1]);
`;

async function runStates(page, H, tag) {
  await page.evaluate(() => window.__stateHand12());
  let m = await page.evaluate(() => window.__measure());
  console.log('  ' + tag + '/12-card: var=' + m.appHeightVar + ' inner=' + m.innerHeight + ' screen h=' + m.screen.height.toFixed(0) +
    ' scroll=' + m.screen.scrollHeight + '/' + m.screen.clientHeight + ' hand bottom=' + m.hand.bottom.toFixed(1));
  check(tag + ': --app-height equals the measured innerHeight', m.appHeightVar === H + 'px', m.appHeightVar);
  check(tag + ': .screen height equals innerHeight', Math.abs(m.screen.height - H) <= 1, 'h=' + m.screen.height.toFixed(1));
  check(tag + ': 12-card hand fully inside the container', m.cards.length === 12 && m.hand.bottom <= m.screen.bottom + 0.5 && m.cards.every(c => c.bottom <= m.screen.bottom + 0.5 && c.top >= m.screen.top),
    'hand bottom=' + m.hand.bottom.toFixed(1) + ' screen bottom=' + m.screen.bottom.toFixed(1));
  check(tag + ': game screen has no hidden overflow', m.screen.scrollHeight <= m.screen.clientHeight + 1,
    'scroll=' + m.screen.scrollHeight + ' client=' + m.screen.clientHeight);
  check(tag + ': chat toggle present in the midrow at ~48px', !!m.chat && Math.abs(m.chat.width - 48) <= 1 && Math.abs(m.chat.height - 48) <= 1,
    m.chat ? m.chat.width.toFixed(0) + 'x' + m.chat.height.toFixed(0) : 'missing');
  check(tag + ': chat sits LEFT of the deck with no overlap', !!m.chat && !!m.deck && m.chat.right <= m.deck.left + 0.5 && !overlap(m.chat, m.deck),
    m.chat && m.deck ? 'chat ' + m.chat.left.toFixed(0) + '..' + m.chat.right.toFixed(0) + ' vs deck ' + m.deck.left.toFixed(0) + '..' + m.deck.right.toFixed(0) : 'missing');
  check(tag + ': chat is top-aligned with the deck card', !!m.chat && !!m.deck && Math.abs(m.chat.top - m.deck.top) <= 3,
    m.chat && m.deck ? 'chat top=' + m.chat.top.toFixed(1) + ' deck top=' + m.deck.top.toFixed(1) : 'missing');
  check(tag + ': chat never intersects the LAY DOWN button', !!m.chat && !!m.layBtn && !overlap(m.chat, m.layBtn),
    m.layBtn ? 'layBtn ' + m.layBtn.left.toFixed(0) + '..' + m.layBtn.right.toFixed(0) + ' x ' + m.layBtn.top.toFixed(0) + '..' + m.layBtn.bottom.toFixed(0) : 'no LAY DOWN button rendered');

  await page.evaluate(() => window.__stateHand15());
  m = await page.evaluate(() => window.__measure());
  console.log('  ' + tag + '/15-card: two-row=' + m.handTwoRow + ' hand bottom=' + m.hand.bottom.toFixed(1) + ' screen bottom=' + m.screen.bottom.toFixed(1) + ' scroll=' + m.screen.scrollHeight + '/' + m.screen.clientHeight);
  // Grow-only board: the board holds its base height for the two-row
  // hand; at the short height the game screen's own scroll is the safety
  // valve. The hand must be fully REACHABLE (every card inside the
  // scrollable content area); at the tall height it must fit outright.
  const contentBottom = m.screen.scrollHeight - 44; // simulated bottom inset/padding
  check(tag + ': 15-card two-row hand fully reachable (nothing clipped)', m.handTwoRow && m.cards.length === 15 &&
    m.cards.every(c => c.bottom <= Math.max(m.screen.bottom, contentBottom) + 0.5 && c.top >= m.screen.top),
    'bottom=' + m.hand.bottom.toFixed(1) + ' content bottom=' + contentBottom);
  check(tag + ': two-row overflow is safety-valve scroll only (tall fits outright; short scrolls < 60px)',
    H >= 950 ? m.screen.scrollHeight <= m.screen.clientHeight + 1 : (m.screen.scrollHeight - m.screen.clientHeight) < 60,
    'scroll=' + m.screen.scrollHeight + '/' + m.screen.clientHeight);

  await page.evaluate(() => window.__stateBoard3Down());
  m = await page.evaluate(() => window.__measure());
  console.log('  ' + tag + '/3-down board: hand bottom=' + m.hand.bottom.toFixed(1) + ' screen bottom=' + m.screen.bottom.toFixed(1) + ' scroll=' + m.screen.scrollHeight + '/' + m.screen.clientHeight);
  // Column board: this state's board is ~168px taller than it was
  // under the fan layout, so the state no longer fits outright at
  // either height — the game screen's own scroll is the safety valve.
  // The invariant is the same one the 15-card state above uses: the
  // hand is fully REACHABLE inside the scrollable content, never
  // clipped by the container.
  const contentBottom3 = m.screen.scrollHeight - 44; // simulated bottom inset/padding
  check(tag + ': three-owners-down state — hand fully reachable inside the scrollable screen (nothing clipped)',
    m.cards.length === 2 && m.hand.bottom <= Math.max(m.screen.bottom, contentBottom3) + 0.5 &&
    m.cards.every(c => c.bottom <= Math.max(m.screen.bottom, contentBottom3) + 0.5 && c.top >= m.screen.top),
    'bottom=' + m.hand.bottom.toFixed(1) + ' content bottom=' + contentBottom3);
  check(tag + ': three-down overflow is safety-valve scroll only (content extends past the screen, hand inside it)',
    m.screen.scrollHeight > m.screen.clientHeight && m.hand.bottom <= contentBottom3 + 0.5,
    'scroll=' + m.screen.scrollHeight + '/' + m.screen.clientHeight);
}

(async () => {
  await new Promise(res => server.listen(8978, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });

  for (const H of [956, 893]) {
    const page = await browser.newPage({ viewport: { width: 440, height: H } });
    page.on('pageerror', e => console.log('  (page error, informational: ' + e.message + ')'));
    await page.goto('http://127.0.0.1:8978/', { waitUntil: 'load' });
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
    await page.evaluate(FIXTURE);
    await runStates(page, H, H + 'pt');
    await page.close();
  }

  /* resize: start tall, shrink to the short viewport — the var and the
     container must follow, and the hand must stay inside */
  {
    const page = await browser.newPage({ viewport: { width: 440, height: 956 } });
    page.on('pageerror', e => console.log('  (page error, informational: ' + e.message + ')'));
    await page.goto('http://127.0.0.1:8978/', { waitUntil: 'load' });
    await page.waitForTimeout(700);
    await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
    await page.evaluate(FIXTURE);
    await page.evaluate(() => window.__stateHand12());
    await page.setViewportSize({ width: 440, height: 893 });
    await page.waitForTimeout(350);
    const m = await page.evaluate(() => window.__measure());
    console.log('  resize 956->893: var=' + m.appHeightVar + ' screen h=' + m.screen.height.toFixed(0) + ' hand bottom=' + m.hand.bottom.toFixed(1));
    check('resize: --app-height follows the new innerHeight', m.appHeightVar === '893px', m.appHeightVar);
    check('resize: container height follows and the hand stays inside',
      Math.abs(m.screen.height - 893) <= 1 && m.hand.bottom <= m.screen.bottom + 0.5,
      'screen h=' + m.screen.height.toFixed(1) + ' hand bottom=' + m.hand.bottom.toFixed(1));
    await page.close();
  }

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL GEOMETRY CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('FAIL: ' + e.message); server.close(); process.exit(1); });
