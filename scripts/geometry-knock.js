#!/usr/bin/env node
/* Live-geometry checks for the IN-FLOW KNOCK / MINE! button (Item 1) and
   the single status note (Item 4), at a real 390x844 phone viewport:
   - the big red button lives inside #actions (in flow, position static),
     NOT as an overlay: while shown it intersects neither the hand nor
     any hand card (the old fixed button covered the last card);
   - the actions row has a fixed height, so the button appearing /
     disappearing causes ZERO layout shift: with the knock window open,
     the hand's rect is identical before and after the player knocks
     (same phase, button hidden);
   - labels: KNOCK for a non-next player, MINE! for the next player;
   - the status note is carried by exactly ONE element (#status) in the
     flip, window and MINE! states.
   Run: node scripts/geometry-knock.js  (exit 1 on any failure) */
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
const close = (a, b) => Math.abs(a - b) < 1;

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [] });
  const HAND = [C(1,3,'s'), C(2,5,'h'), C(3,7,'d'), C(4,9,'c'), C(5,11,'s'), C(6,13,'h'), C(7,2,'d'), C(8,4,'c'), C(9,6,'s'), C(10,8,'h'), C(11,10,'d')];
  const AS = C(900, 1, 's');
  function baseGame(over) {
    return Object.assign({
      round: 2, maxRound: 7, contract: '1 set of 3 + 1 run of 4', phase: 'window', turn: 2, stage: null,
      playsLeft: 0, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 0,
      deckCount: 40, discardTop: AS, discardLive: true, flipCard: null,
      lastDiscard: AS, lastDiscardKind: 'discard', lastDiscardTaker: null,
      window: { discarder: 1, nextSeat: 2, knocks: [] },
      seats: [seat('Kyle', 11, false, false), seat('Tammy Two-Shoes', 10, false, true), seat('Han Slav', 11, false, true), seat('Betsy Bear', 11, false, true)],
      piles: [], myHand: HAND.slice(),
    }, over || {});
  }
  window.__setState = (game, you) => { view = { mode: 'single', you: you || 0, game }; selected = new Set(); show('scr-game'); renderGame(); };
  window.__W = knocks => baseGame({ window: { discarder: 1, nextSeat: 2, knocks: knocks || [], card: AS } });
  window.__M = () => { const g = baseGame({}); g.window = { discarder: 1, nextSeat: 0, knocks: [], card: AS }; return g; };
  window.__F = () => baseGame({ phase: 'flip', window: null, flipCard: AS, discardTop: null, lastDiscard: null, lastDiscardKind: 'flip' });
  window.__probe = () => {
    const kb = document.getElementById('knockBtn');
    const kr = kb.getBoundingClientRect();
    const hand = document.getElementById('hand').getBoundingClientRect();
    const acts = document.getElementById('actions').getBoundingClientRect();
    const cards = [...document.querySelectorAll('#hand .card')].map(c => { const b = c.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; });
    const overlap = cards.some(c => kr.left < c.r && kr.right > c.l && kr.top < c.b && kr.bottom > c.t)
      || (kr.left < hand.right && kr.right > hand.left && kr.top < hand.bottom && kr.bottom > hand.top);
    return {
      shown: getComputedStyle(kb).display !== 'none',
      inActions: !!kb.closest('#actions'),
      position: getComputedStyle(kb).position,
      label: kb.textContent,
      btnW: kr.width, btnH: kr.height,
      handTop: hand.top, handBottom: hand.bottom, handLeft: hand.left, handRight: hand.right,
      actionsH: acts.height,
      overlap,
    };
  };
  window.__carriers = note => {
    const els = [...document.querySelectorAll('#scr-game *')].filter(el => {
      const t = el.textContent || '';
      if (!t.includes(note)) return false;
      return ![...el.children].some(ch => (ch.textContent || '').includes(note));
    });
    return els.map(el => el.id || el.className);
  };`;

(async () => {
  await new Promise(res => server.listen(8993, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto('http://127.0.0.1:8993/', { waitUntil: 'load' });
  await page.waitForTimeout(600);
  await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
  await page.evaluate(FIXTURE);

  /* ---- window open, viewer not next: KNOCK shown, in flow, clear of the hand ---- */
  await page.evaluate(() => window.__setState(window.__W([]), 0));
  await page.waitForTimeout(150);
  const w1 = await page.evaluate(() => window.__probe());
  check('window open: button is shown', w1.shown);
  check('button lives inside #actions (in flow)', w1.inActions);
  check('button is NOT positioned (no overlay)', w1.position === 'static', w1.position);
  check('label is KNOCK for a non-next player', w1.label === 'KNOCK', w1.label);
  check('button is big and wide', w1.btnH >= 50 && w1.btnW >= 280, w1.btnW + 'x' + w1.btnH);
  check('button overlaps neither the hand nor any hand card', w1.overlap === false);
  const c1 = await page.evaluate(() => window.__carriers('Tammy Two-Shoes discarded the A♠.'));
  check('window note carried by exactly one element (#status)', c1.length === 1 && c1[0] === 'status', JSON.stringify(c1));

  /* ---- same window, viewer has knocked: button hides, hand does NOT move ---- */
  await page.evaluate(() => window.__setState(window.__W([0]), 0));
  await page.waitForTimeout(700); // let the seat thump animation settle
  const w2 = await page.evaluate(() => window.__probe());
  check('after knocking: button hidden', !w2.shown);
  check('ZERO layout shift: hand rect identical with the button shown vs hidden',
    close(w2.handTop, w1.handTop) && close(w2.handBottom, w1.handBottom) && close(w2.handLeft, w1.handLeft) && close(w2.handRight, w1.handRight),
    'top ' + w1.handTop + '->' + w2.handTop + ', bottom ' + w1.handBottom + '->' + w2.handBottom);
  check('actions row height is fixed (identical shown vs hidden)', close(w2.actionsH, w1.actionsH), w1.actionsH + ' -> ' + w2.actionsH);

  /* ---- window, viewer is the next player: MINE! ---- */
  await page.evaluate(() => window.__setState(window.__M(), 0));
  await page.waitForTimeout(150);
  const m = await page.evaluate(() => window.__probe());
  check('next player: button shown with MINE! label', m.shown && m.label === 'MINE!', m.label);
  check('MINE! button also clear of the hand', m.overlap === false);
  const cm = await page.evaluate(() => window.__carriers('Tammy Two-Shoes discarded the A♠.'));
  check('next-player note is the plain discard note, carried by exactly one element (#status)', cm.length === 1 && cm[0] === 'status', JSON.stringify(cm));
  const cmOld = await page.evaluate(() => window.__carriers('MINE! takes it free.'));
  check('no element carries the dropped "MINE! takes it free." suffix', cmOld.length === 0, JSON.stringify(cmOld));

  /* ---- flip race: KNOCK shown in flow, note rendered once ---- */
  await page.evaluate(() => window.__setState(window.__F(), 0));
  await page.waitForTimeout(150);
  const f = await page.evaluate(() => window.__probe());
  check('flip: KNOCK shown, in flow, clear of the hand', f.shown && f.label === 'KNOCK' && f.inActions && f.overlap === false, f.label);
  const cf = await page.evaluate(() => window.__carriers('Flip card: A♠ — KNOCK to go first.'));
  check('flip note carried by exactly one element (#status)', cf.length === 1 && cf[0] === 'status', JSON.stringify(cf));

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(err => { console.error('geometry-knock crashed:', err); process.exit(1); });
