#!/usr/bin/env node
/* Live-geometry checks for direct-manipulation draw + the wide board
   fan, at a real 390x844 phone viewport:
   - the Draw / Take buttons are absent from #actions in the draw stage;
   - tapping the deck sends the deck-draw act, tapping the discard
     sends the pile-draw act ('discard', or 'flip' while the flip card
     is on offer) — the exact acts the buttons used to send;
   - taps are inert (no act, no glow) on an opponent's turn, in the
     flip phase, in a knock window, for a dead pile top, under
     must-deck (pile tap only), and when the viewer's seat is
     bot-substituted;
   - the gold drawtap glow sits on the deck whenever the viewer may
     draw and on the discard only when its tap would take;
   - the hand does not move between the draw stage and the act stage
     (the actions row keeps its fixed 66px);
   - board piles fan at a 17px pitch (viewer: 24px), a 12-card run
     compresses to fit its column with no horizontal overflow, covered
     cards' rank+suit corners sit inside the visible strip, and a
     mid-fan run joker's move badge stays the topmost element at its
     center (z-index above the fan).
   Run: node scripts/geometry-drawtap.js  (exit 1 on any failure) */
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
const close = (a, b, tol) => Math.abs(a - b) <= (tol == null ? 1 : tol);

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const seat = (name, count, down, isBot, over) => Object.assign({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [], substituted: false, booted: false, ready: false }, over || {});
  const HAND = [C(1,3,'s'), C(2,5,'h'), C(3,7,'d'), C(4,9,'c'), C(5,11,'s'), C(6,13,'h'), C(7,2,'d'), C(8,4,'c'), C(9,6,'s'), C(10,8,'h'), C(11,10,'d')];
  const AS = C(900, 1, 's');
  const H7 = C(901, 7, 'h');
  const E = (rank, suit, over) => Object.assign({ rank, suit, joker: false, locked: false, moves: 0 }, over || {});
  const run = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
  function baseGame(over) {
    return Object.assign({
      round: 2, maxRound: 7, contract: '1 set of 3 + 1 run of 4', phase: 'turn', turn: 0, stage: 'draw',
      playsLeft: 0, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 0,
      deckCount: 40, discardTop: H7, discardLive: true, flipCard: null,
      lastDiscard: H7, lastDiscardKind: 'discard', lastDiscardTaker: null,
      window: null,
      seats: [seat('Kyle', 11, false, false), seat('Tammy Two-Shoes', 10, false, true), seat('Han Slav', 11, false, true), seat('Betsy Bear', 11, false, true)],
      piles: [], myHand: HAND.slice(),
    }, over || {});
  }
  window.__S = {
    draw: () => baseGame({}),
    drawAct: () => baseGame({ stage: 'act' }),
    drawFlip: () => baseGame({ flipAvailable: AS, discardTop: AS, lastDiscard: AS, lastDiscardKind: 'flip' }),
    drawMust: () => baseGame({ mustDeck: true }),
    drawDead: () => baseGame({ discardLive: false }),
    oppDraw: () => baseGame({ turn: 2 }),
    flip: () => baseGame({ phase: 'flip', stage: null, flipCard: AS, discardTop: null, lastDiscard: null, lastDiscardKind: 'flip' }),
    win: () => baseGame({ phase: 'window', stage: null, discardTop: AS, lastDiscard: AS, window: { discarder: 1, nextSeat: 2, knocks: [], card: AS } }),
    subDraw: () => { const g = baseGame({}); g.seats[0] = seat('Kyle', 11, false, false, { substituted: true }); return g; },
    fan4: () => baseGame({ piles: [run(0, 'h', [5, 6, 7, 8])] }),
    fan12: () => baseGame({ piles: [run(0, 's', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])] }),
    fanJoker: () => baseGame({ piles: [{ owner: 0, type: 'run', entries: [E(5, 'h'), E(6, 'h'), E(7, 'h', { joker: true, moves: 1 }), E(8, 'h')] }] }),
  };
  window.__setState = game => { view = { mode: 'single', you: 0, game }; selected = new Set(); selOrder = []; show('scr-game'); renderGame(); };
  window.__wrapSend = () => {
    window.__sent = [];
    const orig = window.send;
    window.send = o => { window.__sent.push(o); orig(o); };
  };
  window.__drawActs = () => (window.__sent || []).filter(o => o.t === 'act' && o.a === 'draw');
  window.__probe = () => {
    const hand = document.getElementById('hand').getBoundingClientRect();
    const acts = document.getElementById('actions').getBoundingClientRect();
    const deckCard = document.querySelector('#deckslot .card');
    const discCard = document.querySelector('#discardslot .card');
    return {
      actionBtnTexts: [...document.querySelectorAll('#actions button')].map(b => b.textContent),
      deckGlow: document.getElementById('deckcol').classList.contains('drawtap'),
      discGlow: document.getElementById('discardcol').classList.contains('drawtap'),
      deckAnim: deckCard ? getComputedStyle(deckCard).animationName : '',
      handTop: hand.top, handBottom: hand.bottom, actionsH: acts.height,
      drawActs: window.__drawActs(),
    };
  };
  window.__fan = (rootSel) => {
    const pile = document.querySelector(rootSel + ' .pile');
    if (!pile) return null;
    const cards = [...pile.children];
    const row = pile.closest('.piles');
    const lefts = cards.map(c => c.getBoundingClientRect().left);
    const badge = pile.querySelector('.movetag');
    let badgeTop = null;
    if (badge) {
      const b = badge.getBoundingClientRect();
      const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      badgeTop = el === badge;
    }
    return {
      n: cards.length,
      pileW: pile.getBoundingClientRect().width,
      rowW: row ? row.clientWidth : 0,
      pitch: cards.length > 1 ? lefts[1] - lefts[0] : 0,
      cornersVisible: cards.slice(0, -1).every((c, i) => {
        const tl = c.querySelector('.tl');
        if (!tl) return false;
        return tl.getBoundingClientRect().right <= lefts[i + 1] + 2;
      }),
      badgeText: badge ? badge.textContent : null,
      badgeTop,
    };
  };`;

(async () => {
  await new Promise(res => server.listen(8995, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto('http://127.0.0.1:8995/', { waitUntil: 'load' });
  await page.waitForTimeout(600);
  await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
  await page.evaluate(FIXTURE);
  await page.evaluate(() => window.__wrapSend());
  const set = async name => { await page.evaluate(n => { window.__sent = []; window.__setState(window.__S[n]()); }, name); await page.waitForTimeout(120); };
  const probe = () => page.evaluate(() => window.__probe());

  /* ---- draw stage: buttons gone, both stacks glow, taps send the acts ---- */
  await set('draw');
  let p = await probe();
  check('draw stage: no Draw/Take buttons anywhere in #actions',
    !p.actionBtnTexts.some(t => /raw from|ake discard|ake the flip/i.test(t)), JSON.stringify(p.actionBtnTexts));
  check('draw stage: deck glows, discard glows (live top)', p.deckGlow && p.discGlow);
  check('draw stage: the glow is the drawpulse animation on the deck card', p.deckAnim === 'drawpulse', p.deckAnim);
  check('draw stage: actions row is the fixed 66px', close(p.actionsH, 66), 'h=' + p.actionsH);
  const drawHand = p;
  await page.click('#deckslot .card');
  await page.waitForTimeout(80);
  p = await probe();
  check('tapping the deck sends the deck-draw act', p.drawActs.length === 1 && p.drawActs[0].source === 'deck', JSON.stringify(p.drawActs));

  await set('draw');
  await page.click('#discardslot .card');
  await page.waitForTimeout(80);
  p = await probe();
  check('tapping the discard sends the pile-draw act', p.drawActs.length === 1 && p.drawActs[0].source === 'discard', JSON.stringify(p.drawActs));

  /* ---- post-draw: glow gone, hand unmoved ---- */
  await set('drawAct');
  p = await probe();
  check('act stage: no glow on either stack', !p.deckGlow && !p.discGlow);
  check('ZERO layout shift draw -> act: hand rect identical',
    close(p.handTop, drawHand.handTop) && close(p.handBottom, drawHand.handBottom),
    'top ' + drawHand.handTop + '->' + p.handTop + ', bottom ' + drawHand.handBottom + '->' + p.handBottom);
  check('actions row still 66px in the act stage', close(p.actionsH, 66), 'h=' + p.actionsH);

  /* ---- flip card on offer: the pile tap takes it as 'flip' ---- */
  await set('drawFlip');
  p = await probe();
  check('flip on offer: discard glows (it is takeable)', p.discGlow && p.deckGlow);
  await page.click('#discardslot .card');
  await page.waitForTimeout(80);
  p = await probe();
  check("tapping the offered flip card sends source 'flip'", p.drawActs.length === 1 && p.drawActs[0].source === 'flip', JSON.stringify(p.drawActs));

  /* ---- must-deck: pile tap inert, deck tap live ---- */
  await set('drawMust');
  p = await probe();
  check('must-deck: deck glows, discard does NOT glow', p.deckGlow && !p.discGlow);
  await page.click('#discardslot .card');
  await page.waitForTimeout(80);
  p = await probe();
  check('must-deck: tapping the discard sends nothing', p.drawActs.length === 0, JSON.stringify(p.drawActs));
  await page.click('#deckslot .card');
  await page.waitForTimeout(80);
  p = await probe();
  check('must-deck: tapping the deck still draws', p.drawActs.length === 1 && p.drawActs[0].source === 'deck', JSON.stringify(p.drawActs));

  /* ---- dead top: pile tap inert, no glow ---- */
  await set('drawDead');
  p = await probe();
  check('dead top: discard does not glow, deck does', p.deckGlow && !p.discGlow);
  await page.click('#discardslot .card');
  await page.waitForTimeout(80);
  p = await probe();
  check('dead top: tapping the discard sends nothing', p.drawActs.length === 0, JSON.stringify(p.drawActs));

  /* ---- inert states: opponent turn, flip phase, window, substituted ---- */
  for (const [name, label] of [['oppDraw', "opponent's turn"], ['flip', 'flip phase'], ['win', 'knock window'], ['subDraw', 'bot-substituted seat']]) {
    await set(name);
    p = await probe();
    check(label + ': no glow on either stack', !p.deckGlow && !p.discGlow);
    await page.click('#deckslot .card');
    await page.click('#discardslot .card');
    await page.waitForTimeout(80);
    p = await probe();
    check(label + ': tapping deck and discard sends no draw act', p.drawActs.length === 0, JSON.stringify(p.drawActs));
  }

  /* ---- the wide fan: board ---- */
  await set('fan4');
  let f = await page.evaluate(() => window.__fan('#board'));
  check('board 4-card pile fans at a 17px pitch', close(f.pitch, 17, 1.5), 'pitch=' + f.pitch.toFixed(1));
  check('board 4-card pile width reflects the pitch (40 + 3x17)', close(f.pileW, 91, 3), 'w=' + f.pileW.toFixed(1));
  check('covered cards show their full rank+suit corner inside the visible strip', f.cornersVisible);

  await set('fan12');
  f = await page.evaluate(() => window.__fan('#board'));
  const bw = await page.evaluate(() => { const w = document.getElementById('boardwrap'); return { sw: w.scrollWidth, cw: w.clientWidth }; });
  check('board 12-card run compresses: pile fits its column', f.pileW <= f.rowW + 1, 'pile=' + f.pileW.toFixed(1) + ' row=' + f.rowW);
  check('board 12-card run: pitch is the compression value, below 17 and at/above the 8px floor',
    f.pitch < 17 && f.pitch >= 8, 'pitch=' + f.pitch.toFixed(2));
  check('board: no horizontal overflow from the wide fan', bw.sw <= bw.cw + 1, 'scroll=' + bw.sw + ' client=' + bw.cw);

  /* ---- mid-fan joker badge stays visible at the new pitch ---- */
  await set('fanJoker');
  f = await page.evaluate(() => window.__fan('#board'));
  check('mid-fan run joker shows its move badge (1/3)', f.badgeText === '1/3', 'badge=' + f.badgeText);
  check('move badge is the topmost element at its center (paints above the fan)', f.badgeTop === true);

  /* ---- the wide fan: full-screen viewer ---- */
  await set('fan4');
  await page.click('#btnBoard');
  await page.waitForTimeout(200);
  f = await page.evaluate(() => window.__fan('#boardBigBody'));
  check('viewer 4-card pile fans at a 24px pitch', close(f.pitch, 24, 1.5), 'pitch=' + f.pitch.toFixed(1));
  check('viewer covered cards show their full corner', f.cornersVisible);
  await page.evaluate(() => window.__setState(window.__S.fan12()));
  await page.waitForTimeout(150);
  f = await page.evaluate(() => window.__fan('#boardBigBody'));
  check('viewer 12-card run compresses to fit its row', f.pileW <= f.rowW + 1, 'pile=' + f.pileW.toFixed(1) + ' row=' + f.rowW);

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('SUITE ERROR', e); process.exit(1); });
