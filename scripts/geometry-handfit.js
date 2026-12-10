#!/usr/bin/env node
/* Geometric verification for the hand-clipping fix (Playwright, Chromium).
   Serves public/ locally, loads the real client at 390x844 with simulated
   iPhone safe-area insets (59px top / 34px bottom, Dynamic Island class),
   injects fabricated game states through the page's own renderGame(), and
   measures bounding boxes:
     A) the user's exact shape — Round 1, three pile groups on the board
        (one set grown to 4), current player DOWN with a 2-card hand,
        stage 'act', playsLeft 3, 1 card selected: the hand and the
        selected card's checkmark badge must be FULLY VISIBLE inside
        the 844px viewport — the fan board is owner-bounded (3 owners
        -> the snug density, 182px), so the whole screen fits with no
        scroll at all.
     B) mid-game regression — 4 owners down, 2 piles each (set of 4 +
        run of 6), 11-card hand: the board sits at its four-owner
        bound (174, compact density) with NO internal scroll, and the
        hand is fully visible in the viewport.
     C) two-row hand regression — 15 cards: both rows fully reachable
        (the screen's safety-valve scroll covers the two-row hand).
   Run: node scripts/geometry-handfit.js  (exit 1 on any failure) */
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

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const E = (rank, suit) => ({ rank, suit, joker: false, locked: false, moves: 0 });
  const set = (owner, rank, n) => ({ owner, type: 'set', entries: Array.from({length: n}, (_, i) => E(rank, ['s','h','d','c'][i % 4])) });
  const run = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
  const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null });
  function baseGame(over) {
    return Object.assign({
      round: 1, maxRound: 7, contract: '2 sets of 3', phase: 'turn', turn: 0, stage: 'act',
      playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
      deckCount: 41, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
      lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
      seats: [], piles: [], myHand: [],
    }, over);
  }
  window.__setState = (game, selIds) => {
    view = { mode: 'single', you: 0, game };
    selected = new Set(selIds || []);
    show('scr-game');
    renderGame();
  };
  window.__measure = () => {
    const r = el => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height }; };
    const hand = document.querySelector('#hand');
    const cards = [...document.querySelectorAll('#hand .card')].map(r);
    const badge = document.querySelector('#hand .selbadge');
    const bw = document.querySelector('#boardwrap');
    const scr = document.querySelector('#scr-game');
    return {
      hand: r(hand), cards, badge: badge ? r(badge) : null,
      boardClient: bw.clientHeight, boardScroll: bw.scrollHeight,
      discardCls: (document.querySelector('#discardslot .card') || { className: '' }).className,
      discardFilter: (() => { const c = document.querySelector('#discardslot .card'); return c ? getComputedStyle(c).filter : ''; })(),
      screenScroll: scr.scrollHeight, handTwoRow: hand.classList.contains('tworow'),
      selcountExists: !!document.querySelector('#selcount'),
      boardH: bw.getBoundingClientRect().height, boardTop: bw.getBoundingClientRect().top,
      // the sort buttons live in their own always-on bar (#sortbar)
      // since the v18-sortfix build — the actions row carries only the
      // phase/turn controls, so read both for the "all controls
      // rendered" check below
      actionsText: document.querySelector('#actions').textContent + ' ' + document.querySelector('#sortbar').textContent,
    };
  };
`;

(async () => {
  await new Promise(res => server.listen(8977, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', e => console.log('  (page error, informational: ' + e.message + ')'));
  await page.goto('http://127.0.0.1:8977/', { waitUntil: 'load' });
  await page.waitForTimeout(700);
  // simulate the iPhone safe-area insets inside the .screen padding budget
  await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
  await page.evaluate(FIXTURE);

  /* ---------- A) the user's exact shape ---------- */
  await page.evaluate(() => {
    const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
    const E = (rank, suit) => ({ rank, suit, joker: false, locked: false, moves: 0 });
    const set = (owner, rank, n) => ({ owner, type: 'set', entries: Array.from({ length: n }, (_, i) => E(rank, ['s', 'h', 'd', 'c'][i % 4])) });
    const run = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
    const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null });
    const game = {
      round: 1, maxRound: 7, contract: '2 sets of 3', phase: 'turn', turn: 0, stage: 'act',
      playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
      deckCount: 41, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
      lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
      seats: [seat('Kyle', 2, true, false), seat('Pam the Hammer', 5, true, true), seat('Toothless Darryl', 6, true, true), seat('Billy Bob', 4, true, true)],
      piles: [set(0, 8, 3), set(1, 12, 4), set(2, 4, 3), run(2, 'h', [5, 6, 7, 8])],
      myHand: [C(1, 9, 'd'), C(2, 13, 'c')],
    };
    window.__setState(game, [1]);
  });
  let m = await page.evaluate(() => window.__measure());
  console.log('  A) hand bottom=' + m.hand.bottom.toFixed(1) + ' (viewport 844), cards=' +
    m.cards.map(c => c.bottom.toFixed(0)).join('/') + ', board client/scroll=' + m.boardClient + '/' + m.boardScroll +
    ', actions="' + m.actionsText.replace(/\s+/g, ' ').trim() + '", selcount exists=' + m.selcountExists);
  check('A: DOWN-player controls all rendered (PLAY ON A PILE + DISCARD in #actions, Sorts in #sortbar) and NO selection-count row',
    m.actionsText.includes('PLAY ON A PILE') && m.actionsText.includes('DISCARD') && m.actionsText.includes('Sort: Rank') && m.actionsText.includes('Sort: Suit') && !m.selcountExists);
  // Fan board (restored): the board is owner-bounded, so this state
  // fits the viewport OUTRIGHT — hand, cards and badge fully visible
  // with zero scrolling. The pre-columns invariant, restored verbatim.
  check('A: hand element fully visible inside the viewport (no scrolling needed)', m.hand.bottom <= 844 && m.hand.top >= 0,
    'bottom=' + m.hand.bottom.toFixed(1));
  check('A: both hand cards fully visible inside the viewport', m.cards.length === 2 && m.cards.every(c => c.bottom <= 844 && c.top >= 0),
    m.cards.map(c => c.top.toFixed(0) + '..' + c.bottom.toFixed(0)).join(', '));
  check('A: selected card checkmark badge fully visible (no clipping)',
    !!m.badge && m.badge.top >= 0 && m.badge.bottom <= 844, m.badge ? 'badge ' + m.badge.top.toFixed(0) + '..' + m.badge.bottom.toFixed(0) : 'no badge');
  check('A: no real overflow — the scrollable area extends at most a home-indicator strip past the screen',
    m.screenScroll - 44 <= 844 + 42 + 1, 'scrollHeight=' + m.screenScroll);
  check('A: board fits its owner-bounded height with NO internal scrolling',
    m.boardScroll <= m.boardClient + 1, 'scroll=' + m.boardScroll + ' client=' + m.boardClient);

  /* ---------- B) mid-game compact-board regression ---------- */
  await page.evaluate(() => {
    const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
    const E = (rank, suit) => ({ rank, suit, joker: false, locked: false, moves: 0 });
    const set = (owner, rank, n) => ({ owner, type: 'set', entries: Array.from({ length: n }, (_, i) => E(rank, ['s', 'h', 'd', 'c'][i % 4])) });
    const run = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
    const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null });
    const piles = [];
    [0, 1, 2, 3].forEach(o => { piles.push(set(o, 8 + o, 4)); piles.push(run(o, ['s', 'h', 'd', 'c'][o], [4, 5, 6, 7, 8, 9])); });
    const game = {
      round: 3, maxRound: 7, contract: '2 runs of 4', phase: 'turn', turn: 0, stage: 'draw',
      playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
      deckCount: 30, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
      lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
      seats: [seat('Kyle', 11, true, false), seat('Pam the Hammer', 9, true, true), seat('Toothless Darryl', 10, true, true), seat('Billy Bob', 8, true, true)],
      piles,
      myHand: Array.from({ length: 11 }, (_, i) => C(100 + i, (i % 13) + 1, ['s', 'h', 'd', 'c'][i % 4])),
    };
    window.__setState(game, []);
  });
  m = await page.evaluate(() => window.__measure());
  console.log('  B) board client/scroll=' + m.boardClient + '/' + m.boardScroll + ', board h=' + m.boardH + ', hand bottom=' + m.hand.bottom.toFixed(1) + ', screen scrollHeight=' + m.screenScroll);
  // Fan board: four owners -> the compact density bound (174), the
  // content fits it exactly (no internal scroll), and the 11-card
  // hand is fully visible in the viewport.
  check('B: mid-game board sits at the four-owner bound (174) with NO internal scrolling',
    Math.abs(m.boardH - 174) <= 1 && m.boardScroll <= m.boardClient + 1,
    'boardH=' + m.boardH + ' scroll=' + m.boardScroll + ' client=' + m.boardClient);
  check('B: hand fully visible inside the viewport', m.hand.bottom <= 844,
    'bottom=' + m.hand.bottom.toFixed(1));

  /* ---------- C) two-row hand regression ---------- */
  await page.evaluate(() => {
    const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
    const E = (rank, suit) => ({ rank, suit, joker: false, locked: false, moves: 0 });
    const set = (owner, rank, n) => ({ owner, type: 'set', entries: Array.from({ length: n }, (_, i) => E(rank, ['s', 'h', 'd', 'c'][i % 4])) });
    const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null });
    const game = {
      round: 2, maxRound: 7, contract: 'set of 3 + run of 4', phase: 'turn', turn: 0, stage: 'act',
      playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
      deckCount: 35, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
      lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
      seats: [seat('Kyle', 15, false, false), seat('Pam the Hammer', 11, false, true), seat('Toothless Darryl', 11, true, true), seat('Billy Bob', 11, false, true)],
      piles: [set(2, 7, 3)],
      myHand: Array.from({ length: 15 }, (_, i) => C(200 + i, (i % 13) + 1, ['s', 'h', 'd', 'c'][i % 4])),
    };
    window.__setState(game, []);
  });
  m = await page.evaluate(() => window.__measure());
  console.log('  C) two-row=' + m.handTwoRow + ', hand bottom=' + m.hand.bottom.toFixed(1) + ', cards=' + m.cards.length +
    ', board client/scroll=' + m.boardClient + '/' + m.boardScroll + ', board h=' + m.boardH + ', screen scrollHeight=' + m.screenScroll);
  check('C: hand is in two-row mode at 15 cards', m.handTwoRow && m.cards.length === 15);
  // The board does NOT yield for the two-row hand — its height is the
  // owner-count function (one owner -> the 140 base) and the game
  // screen's own scroll is the safety valve. The hand must stay fully
  // REACHABLE: every card above the bottom of the scrollable content
  // area.
  check('C: board holds its base height for one owner (140) — it never shrinks for the hand', Math.abs(m.boardH - 140) <= 1, 'boardH=' + m.boardH);
  check('C: both hand rows fully reachable inside the scrollable screen',
    m.cards.every(c => c.bottom <= m.screenScroll - 44 + 1 && c.top >= 0),
    'hand bottom=' + m.hand.bottom.toFixed(1) + ' content bottom=' + (m.screenScroll - 44));

  /* ---------- D) dead discard-pile face (grey = DEAD only: a not-live top;
       the knock window and mustDeck show a live top in FULL color) ---------- */
  const deadBase = `
    const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
    const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null });
    const mk = over => Object.assign({
      round: 1, maxRound: 7, contract: '2 sets of 3', phase: 'turn', turn: 0, stage: 'draw',
      playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
      deckCount: 41, discardTop: C(900, 12, 'd'), discardLive: true, flipCard: null,
      lastDiscard: C(900, 12, 'd'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
      seats: [seat('Kyle', 11, false, false), seat('Pam the Hammer', 11, false, true), seat('Toothless Darryl', 11, false, true), seat('Billy Bob', 11, false, true)],
      piles: [], myHand: [C(1, 9, 'd'), C(2, 13, 'c')],
    }, over);
  `;
  await page.evaluate(deadBase + `window.__setState(mk({ phase: 'window', window: { discarder: 1, nextSeat: 0, knocks: [], endsAt: Date.now() + 5000 } }), []);`);
  m = await page.evaluate(() => window.__measure());
  console.log('  D1) window open, live top: discard cls="' + m.discardCls + '", filter=' + m.discardFilter);
  check('D1: knock window open with a LIVE top -> discard face full color (it is being fought over)',
    !m.discardCls.includes('deadcard') && (m.discardFilter === 'none' || m.discardFilter === ''));
  await page.evaluate(deadBase + `window.__setState(mk({ mustDeck: true }), []);`);
  m = await page.evaluate(() => window.__measure());
  console.log('  D2) mustDeck draw, live top: discard cls="' + m.discardCls + '", filter=' + m.discardFilter);
  check('D2: my draw stage + mustDeck with a LIVE top -> discard face full color',
    !m.discardCls.includes('deadcard') && (m.discardFilter === 'none' || m.discardFilter === ''));
  await page.evaluate(deadBase + `window.__setState(mk({}), []);`);
  m = await page.evaluate(() => window.__measure());
  console.log('  D3) normal draw: discard cls="' + m.discardCls + '", filter=' + m.discardFilter);
  check('D3: normal takeable draw -> discard face full color',
    !m.discardCls.includes('deadcard') && (m.discardFilter === 'none' || m.discardFilter === ''));
  await page.evaluate(deadBase + `window.__setState(mk({ discardLive: false }), []);`);
  m = await page.evaluate(() => window.__measure());
  console.log('  D4) not-live top: discard cls="' + m.discardCls + '", filter=' + m.discardFilter);
  check('D4: pile top is NOT the live discard -> discard face is dead (class + grayscale filter)',
    m.discardCls.includes('deadcard') && m.discardFilter.includes('grayscale'));

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL GEOMETRY CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('FAIL: ' + e.message); server.close(); process.exit(1); });
