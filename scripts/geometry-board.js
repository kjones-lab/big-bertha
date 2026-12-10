#!/usr/bin/env node
/* Geometry + DOM checks for the STABLE GROW-ONLY board (Item 2 as
   amended), the board viewer, the standing pill, and the knock glow +
   knocking hand. Serves public/ locally and drives Chromium:
   - empty board: height == base (140) and top edge anchored directly
     under the seats row;
   - piles staged: height grows, top edge does NOT move;
   - fewer piles mid-round: height does NOT shrink (ratchet);
   - takeback bar shown/hidden: board height and top unchanged;
   - new round: back to base;
   - worst-case board (4 owners x 3 piles x 10 cards): height == the
     owner-count bound (174) — pile length cannot stretch it — with
     NO internal scroll, hand still reachable via the safety valve;
   - viewer: BOARD toggle label sync, board tap, CLOSE, all piles at
     hand size;
   - knock glow + hand: knocker's seat only, seat geometry identical
     with and without;
   - standing pill: medals/totals once a round is scored, absent in R1.
   Viewports: 390x844 (simulated phone insets 121/44) and 360x640.
   Run: node scripts/geometry-board.js  (exit 1 on any failure) */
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

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const E = (rank, suit) => ({ rank, suit, joker: false, locked: false, moves: 0 });
  const set = (owner, rank, n) => ({ owner, type: 'set', entries: Array.from({length: n}, (_, i) => E(rank, ['s','h','d','c'][i % 4])) });
  const run = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
  const seat = (name, count, down, isBot, extra) => Object.assign({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [], substituted: false }, extra || {});
  const NAMES = ['Kyle', 'Pam the Hammer', 'Toothless Darryl', 'Billy Bob'];
  const baseGame = (over) => Object.assign({
    round: 1, maxRound: 7, contract: '2 sets of 3', phase: 'turn', turn: 0, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
    deckCount: 41, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
    lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
    seats: NAMES.map((n, i) => seat(n, 11, false, i !== 0)),
    piles: [], myHand: [C(1, 9, 'd'), C(2, 13, 'c')],
  }, over || {});
  window.__setState = (game, mode) => { view = { mode: mode || 'single', you: 0, game }; selected = new Set(); show('scr-game'); renderGame(); };
  window.__board = () => {
    const bw = document.querySelector('#boardwrap'), bd = document.querySelector('#board');
    const seats = document.querySelector('#seats'), hand = document.querySelector('#hand');
    const scr = document.querySelector('#scr-game');
    const r = bw.getBoundingClientRect(), sr = seats.getBoundingClientRect(), hr = hand.getBoundingClientRect();
    return { h: r.height, top: r.top, seatsBottom: sr.bottom, handBottom: hr.bottom,
      boardScroll: bw.scrollHeight, boardClient: bw.clientHeight,
      screenScroll: scr.scrollHeight, screenClient: scr.clientHeight };
  };
`;

async function boardSuite(page, tag, padBottom) {
  const M = () => page.evaluate(() => window.__board());
  // 1) empty board
  await page.evaluate(() => window.__setState(window.__baseGame({ piles: [] })));
  let m = await M();
  console.log('  ' + tag + ' empty: board h=' + m.h.toFixed(0) + ' top=' + m.top.toFixed(1) + ' seatsBottom=' + m.seatsBottom.toFixed(1));
  check(tag + ': empty board is exactly the base height (140)', Math.abs(m.h - 140) <= 1, 'h=' + m.h);
  check(tag + ': board top anchored directly under the seats', Math.abs(m.top - (m.seatsBottom + 6)) <= 2, 'gap=' + (m.top - m.seatsBottom).toFixed(1));
  const top0 = m.top;
  // 2) grown board
  await page.evaluate(() => window.__setState(window.__baseGame({
    piles: [window.__mkSet(0, 8, 3), window.__mkRun(0, 'h', [5, 6, 7, 8]), window.__mkSet(1, 12, 4),
      window.__mkSet(2, 4, 3), window.__mkRun(2, 's', [9, 10, 11, 12]), window.__mkSet(3, 2, 3)],
  })));
  m = await M();
  console.log('  ' + tag + ' grown: board h=' + m.h.toFixed(0) + ' top=' + m.top.toFixed(1));
  check(tag + ': board grew to fit its piles', m.h > 140, 'h=' + m.h.toFixed(0));
  check(tag + ': top edge did not move when the board grew', Math.abs(m.top - top0) <= 1, 'top=' + m.top.toFixed(1));
  const grownH = m.h;
  // 3) ratchet: fewer piles, same round
  await page.evaluate(() => window.__setState(window.__baseGame({ piles: [window.__mkSet(0, 8, 3)] })));
  m = await M();
  check(tag + ': mid-round the board never shrinks (ratchet holds)', Math.abs(m.h - grownH) <= 1, 'h=' + m.h.toFixed(0) + ' vs grown ' + grownH.toFixed(0));
  // 4) takeback bar toggle changes nothing
  const sub = await page.evaluate(() => {
    const g = window.__baseGame({ piles: [window.__mkSet(0, 8, 3)] });
    g.seats[0] = window.__mkSeat('Kyle', 9, true, false, { substituted: true });
    window.__setState(g, 'multi');
    return { ...window.__board(), barOn: document.querySelector('#takebackbar').classList.contains('on') };
  });
  const nosub = await page.evaluate(() => {
    const g = window.__baseGame({ piles: [window.__mkSet(0, 8, 3)] });
    window.__setState(g, 'multi');
    return window.__board();
  });
  const tbVisible = sub.barOn;
  console.log('  ' + tag + ' takeback on/off: h=' + sub.h.toFixed(0) + '/' + nosub.h.toFixed(0) + ' top=' + sub.top.toFixed(1) + '/' + nosub.top.toFixed(1) + ' barOn=' + tbVisible);
  check(tag + ': takeback bar really was shown in the substituted state', tbVisible);
  check(tag + ': takeback bar appearing/disappearing does not move or resize the board',
    Math.abs(sub.h - nosub.h) <= 1 && Math.abs(sub.top - nosub.top) <= 1);
  // 5) new round resets to base
  await page.evaluate(() => window.__setState(window.__baseGame({ round: 2, piles: [] })));
  m = await M();
  check(tag + ': a new round resets the board to base height', Math.abs(m.h - 140) <= 1, 'h=' + m.h);
  // 6) worst case: 4 owners x 3 piles x 10 cards — the height is the
  // owner-count bound, pile length cannot stretch it, no internal scroll
  const cap = await page.evaluate(() => {
    const piles = [];
    [0, 1, 2, 3].forEach(owner => {
      piles.push(window.__mkRun(owner, 's', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
      piles.push(window.__mkRun(owner, 'h', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
      piles.push(window.__mkSet(owner, 9, 10));
    });
    window.__setState(window.__baseGame({ round: 7, piles }));
    return window.__board();
  });
  console.log('  ' + tag + ' worst: board h=' + cap.h.toFixed(0) + ' (owner bound 174) boardScroll=' + cap.boardScroll + '/' + cap.boardClient +
    ' handBottom=' + cap.handBottom.toFixed(0) + ' screenScroll=' + cap.screenScroll);
  check(tag + ': worst-case board stops at the owner-count bound (4 owners -> 174)', Math.abs(cap.h - 174) <= 1, 'h=' + cap.h.toFixed(0));
  check(tag + ': worst-case board has NO internal scroll (content fits its height)', cap.boardScroll <= cap.boardClient + 1,
    cap.boardScroll + ' vs ' + cap.boardClient);
  check(tag + ': hand fully reachable with a worst-case board (safety-valve screen scroll)',
    cap.handBottom <= cap.screenScroll - padBottom + 1, 'hand bottom=' + cap.handBottom.toFixed(0) + ' content bottom=' + (cap.screenScroll - padBottom));
  return { grownH, capH: cap.h };
}

(async () => {
  await new Promise(r => server.listen(8983, '127.0.0.1', r));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  try {
    /* ---------- 390x844 ---------- */
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:8983/', { waitUntil: 'load' });
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
    // expose fixture builders on window for the evaluate strings
    await page.evaluate(FIXTURE.replace('window.__setState', 'window.__mkSet = set; window.__mkRun = run; window.__mkSeat = seat; window.__baseGame = baseGame; window.__setState'));
    const r390 = await boardSuite(page, '390x844', 44);

    /* ---------- viewer (390) ---------- */
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 3, piles: [window.__mkSet(0, 8, 3), window.__mkRun(1, 'h', [5, 6, 7, 8]), window.__mkSet(2, 4, 3)],
    })));
    await page.click('#btnBoard');
    let v = await page.evaluate(() => ({
      on: document.querySelector('#ovlBoard').classList.contains('on'),
      label: document.querySelector('#btnBoard').textContent,
      piles: document.querySelectorAll('#boardBigBody .pile').length,
      cardW: document.querySelector('#boardBigBody .card').getBoundingClientRect().width,
      owners: document.querySelectorAll('#boardBigBody .owner').length,
    }));
    check('viewer: BOARD button opens the overlay, label flips to HIDE BOARD', v.on && v.label === 'HIDE BOARD', JSON.stringify(v));
    check('viewer: renders every pile, grouped by owner, at hand size (54px)',
      v.piles === 3 && v.owners === 3 && Math.abs(v.cardW - 54) <= 1, JSON.stringify(v));
    // like SCORES, the open overlay covers the top bar, so the toggle-off
    // path a player actually uses is the backdrop tap (same bbSetBoard)
    await page.click('#ovlBoard', { position: { x: 6, y: 300 } });
    v = await page.evaluate(() => ({ on: document.querySelector('#ovlBoard').classList.contains('on'), label: document.querySelector('#btnBoard').textContent }));
    check('viewer: backdrop tap toggles it closed and the label agrees', !v.on && v.label === 'BOARD');
    await page.click('#boardwrap');
    v = await page.evaluate(() => ({ on: document.querySelector('#ovlBoard').classList.contains('on'), label: document.querySelector('#btnBoard').textContent }));
    check('viewer: tapping the board opens it too (label in sync)', v.on && v.label === 'HIDE BOARD');
    await page.click('#btnCloseBoard');
    v = await page.evaluate(() => ({ on: document.querySelector('#ovlBoard').classList.contains('on'), label: document.querySelector('#btnBoard').textContent }));
    check('viewer: CLOSE closes it and the label agrees', !v.on && v.label === 'BOARD');

    /* ---------- knock glow + hand (390) ---------- */
    const seatGeom = async win => page.evaluate(w => {
      const g = window.__baseGame({ round: 2 });
      if (w) {
        g.phase = 'window';
        g.window = { discarder: 0, nextSeat: 1, knocks: [2], card: { id: 900, rank: 5, suit: 'h', joker: false }, endsAt: Date.now() + 5000 };
      }
      window.__setState(g);
      const seats = [...document.querySelectorAll('#seats .seat')];
      return {
        geom: seats.map(s => { const r = s.getBoundingClientRect(); return [r.top, r.height]; }),
        rowH: document.querySelector('#seats').getBoundingClientRect().height,
        knocked: seats.map(s => s.classList.contains('knocked')),
        hands: seats.map(s => !!s.querySelector('.knockhand')),
        glow: (() => { const s = seats.find(x => x.classList.contains('knocked')); return s ? getComputedStyle(s).boxShadow : ''; })(),
      };
    }, win);
    const withWin = await seatGeom(true);
    const noWin = await seatGeom(false);
    console.log('  glow: knocked=' + JSON.stringify(withWin.knocked) + ' hands=' + JSON.stringify(withWin.hands) + ' shadow=' + withWin.glow.slice(0, 60));
    check('glow: only the knocker\'s seat gets the knocked class', JSON.stringify(withWin.knocked) === '[false,false,true,false]');
    check('glow: green shadow is actually applied', /46,\s*204,\s*113/.test(withWin.glow), withWin.glow.slice(0, 80));
    check('hand: the ✊ badge sits on the knocker\'s seat only', JSON.stringify(withWin.hands) === '[false,false,true,false]');
    check('hand+glow: window closed -> nobody has either', noWin.knocked.every(x => !x) && noWin.hands.every(x => !x));
    check('hand+glow: seat geometry is IDENTICAL with and without (pure overlay, no reflow)',
      JSON.stringify(withWin.geom) === JSON.stringify(noWin.geom) && withWin.rowH === noWin.rowH,
      'rowH ' + withWin.rowH + ' vs ' + noWin.rowH);

    /* ---------- standing pill (390) ---------- */
    const pill = await page.evaluate(() => {
      const g = window.__baseGame({ round: 2 });
      const totals = [30, 10, 10, 55];
      g.seats = g.seats.map((s, i) => window.__mkSeat(s.name, 11, false, i !== 0, { total: totals[i], roundScores: [totals[i]] }));
      window.__setState(g);
      return [...document.querySelectorAll('#seats .standpill')].map(e => e.textContent);
    });
    check('standing pill: medals + totals per seat (shared 1st)', JSON.stringify(pill) === JSON.stringify(['🥉30', '🥇10', '🥇10', '4th 55']), pill.join(' '));
    const noPill = await page.evaluate(() => {
      window.__setState(window.__baseGame({ round: 1 }));
      return document.querySelectorAll('#seats .standpill').length;
    });
    check('standing pill: absent during Round 1 before any scoring', noPill === 0);
    await page.close();

    /* ---------- 360x640 ---------- */
    const page2 = await browser.newPage({ viewport: { width: 360, height: 640 } });
    await page2.goto('http://127.0.0.1:8983/', { waitUntil: 'load' });
    await page2.waitForTimeout(500);
    await page2.evaluate(FIXTURE.replace('window.__setState', 'window.__mkSet = set; window.__mkRun = run; window.__mkSeat = seat; window.__baseGame = baseGame; window.__setState'));
    const r360 = await boardSuite(page2, '360x640', 10);
    console.log('  SUMMARY 390x844: grown board=' + r390.grownH.toFixed(0) + 'px, worst-case board=' + r390.capH.toFixed(0) + 'px');
    console.log('  SUMMARY 360x640: grown board=' + r360.grownH.toFixed(0) + 'px, worst-case board=' + r360.capH.toFixed(0) + 'px');
    await page2.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL GEOMETRY CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
