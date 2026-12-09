#!/usr/bin/env node
/* Live-geometry checks for the sort-buttons build (v18-sortfix), at a
   real 390x844 phone viewport. CORRECTED behavior (an earlier build
   gated the buttons to arrange + the viewer's own turn; the user
   wants them available at ALL times — arranging while others play
   is normal play):
   - the Sort: Rank / Sort: Suit buttons live in a permanent #sortbar
     above the hand and are PRESENT and VISIBLE in every game state:
     arrange, the viewer's turn (draw + act), an OPPONENT's turn,
     the flip phase, a knock window, and round end;
   - they are FUNCTIONAL in those states: real clicks during the
     arrange phase, an opponent's turn, the flip phase and a knock
     window actually reorder the hand (Ace HIGH, after the King) and
     emit the sort act;
   - the hand does NOT move across turn changes: hand top is identical
     in arrange / draw / act / opponent-turn / flip / round-end
     states, the actions row stays at its fixed 66px, the sortbar
     height is constant, and within a knock window the hand rect is
     identical with the KNOCK button shown vs hidden (the established
     zero-shift invariant, now with the sortbar in the column).
   Run: node scripts/geometry-sortgate.js  (exit 1 on any failure) */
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
  const JK = id => ({ id, rank: 0, suit: 'j', joker: true });
  const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [], substituted: false, booted: false, ready: false });
  const HAND = [C(1,3,'s'), C(2,5,'h'), C(3,7,'d'), C(4,9,'c'), C(5,11,'s'), C(6,13,'h'), C(7,2,'d'), C(8,4,'c'), C(9,6,'s'), C(10,8,'h'), C(11,10,'d')];
  const AS = C(900, 1, 's');
  // scrambled hand for the click tests: A♠ 3♥ K♠ 2♦ Q♣
  const SCRAM = [C(20,1,'s'), C(21,3,'h'), C(22,13,'s'), C(23,2,'d'), C(24,12,'c')];
  // scrambled hand for the suit click test (same shape as the units)
  const SUITSCRAM = [C(1,13,'h'), C(2,1,'h'), C(3,12,'h'), C(4,1,'s'), C(5,13,'s'), JK(6), C(7,2,'h')];
  function baseGame(over) {
    return Object.assign({
      round: 2, maxRound: 7, contract: '1 set of 3 + 1 run of 4', phase: 'turn', turn: 0, stage: 'act',
      playsLeft: 0, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 0,
      deckCount: 40, discardTop: AS, discardLive: true, flipCard: null,
      lastDiscard: AS, lastDiscardKind: 'discard', lastDiscardTaker: null,
      window: null,
      seats: [seat('Kyle', 11, false, false), seat('Tammy Two-Shoes', 10, false, true), seat('Han Slav', 11, false, true), seat('Betsy Bear', 11, false, true)],
      piles: [], myHand: HAND.slice(),
    }, over || {});
  }
  const WIN = knocks => ({ discarder: 1, nextSeat: 2, knocks: knocks || [], card: AS });
  window.__S = {
    arrange: () => baseGame({ phase: 'arrange', turn: 0, stage: null }),
    draw: () => baseGame({ phase: 'turn', turn: 0, stage: 'draw' }),
    act: () => baseGame({ phase: 'turn', turn: 0, stage: 'act' }),
    opp: () => baseGame({ phase: 'turn', turn: 2, stage: 'draw' }),
    flip: () => baseGame({ phase: 'flip', turn: 0, stage: null, flipCard: AS, discardTop: null, lastDiscard: null, lastDiscardKind: 'flip' }),
    winOn: () => baseGame({ phase: 'window', turn: 2, stage: null, window: WIN([]) }),
    winOff: () => baseGame({ phase: 'window', turn: 2, stage: null, window: WIN([0]) }),
    rend: () => baseGame({ phase: 'roundEnd', turn: 0, stage: null }),
    oppSort: () => baseGame({ phase: 'turn', turn: 2, stage: 'draw', myHand: SCRAM.slice() }),
    flipSort: () => baseGame({ phase: 'flip', turn: 0, stage: null, flipCard: AS, discardTop: null, lastDiscard: null, lastDiscardKind: 'flip', myHand: SCRAM.slice() }),
    winSort: () => baseGame({ phase: 'window', turn: 2, stage: null, window: WIN([]), myHand: SCRAM.slice() }),
    arrSuit: () => baseGame({ phase: 'arrange', turn: 0, stage: null, myHand: SUITSCRAM.slice() }),
  };
  window.__setState = game => {
    view = { mode: 'single', you: 0, game };
    selected = new Set(); selOrder = [];
    show('scr-game'); renderGame();
  };
  window.__wrapSend = () => {
    window.__sent = [];
    const orig = window.send;
    window.send = o => { window.__sent.push(o); orig(o); };
  };
  window.__probe = () => {
    const vis = el => { if (!el) return false; const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).display !== 'none'; };
    const hand = document.getElementById('hand').getBoundingClientRect();
    const acts = document.getElementById('actions').getBoundingClientRect();
    const sbar = document.getElementById('sortbar').getBoundingClientRect();
    return {
      sortRank: vis(document.getElementById('btnSortRank')),
      sortSuit: vis(document.getElementById('btnSortSuit')),
      inSortbar: !!document.getElementById('btnSortRank').closest('#sortbar'),
      inActions: !!document.getElementById('btnSortRank').closest('#actions'),
      inGameScreen: !!document.getElementById('btnSortRank').closest('#scr-game'),
      sortbarAboveHand: sbar.bottom <= hand.top + 1,
      handTop: hand.top, handBottom: hand.bottom, actionsH: acts.height, sortbarH: sbar.height,
      handIds: view.game.myHand.map(c => c.id),
      handDom: [...document.querySelectorAll('#hand .card')].map(el => { const tl = el.querySelector('.tl'); return tl ? tl.textContent.trim() : 'JOKER'; }),
      sortActs: (window.__sent || []).filter(o => o.t === 'act' && o.a === 'sort'),
    };
  };`;

(async () => {
  await new Promise(res => server.listen(8997, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto('http://127.0.0.1:8997/', { waitUntil: 'load' });
  await page.waitForTimeout(600);
  await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
  await page.evaluate(FIXTURE);
  await page.evaluate(() => window.__wrapSend());
  const stage = async name => {
    await page.evaluate(n => window.__setState(window.__S[n]()), name);
    await page.waitForTimeout(120);
    return page.evaluate(() => window.__probe());
  };

  /* ---- presence: EVERY game state shows both buttons ---- */
  const states = {};
  for (const n of ['arrange', 'draw', 'act', 'opp', 'flip', 'winOn', 'rend']) {
    states[n] = await stage(n);
    check(n + ': both sort buttons present and visible', states[n].sortRank && states[n].sortSuit);
  }
  check('buttons live in #sortbar inside the game screen (not rebuilt inside #actions)',
    states.opp.inSortbar && states.opp.inGameScreen && !states.opp.inActions);
  check('sortbar sits directly above the hand', states.opp.sortbarAboveHand);

  /* ---- geometry: the hand does not move across turn changes ---- */
  const ref = states.arrange;
  for (const n of ['draw', 'act', 'opp', 'flip', 'rend']) {
    check('hand top identical: arrange vs ' + n,
      close(states[n].handTop, ref.handTop), ref.handTop.toFixed(1) + ' vs ' + states[n].handTop.toFixed(1));
    check('actions row stays at its fixed 66px: ' + n,
      close(states[n].actionsH, 66), 'h=' + states[n].actionsH.toFixed(1));
    check('sortbar height constant: ' + n,
      close(states[n].sortbarH, ref.sortbarH), ref.sortbarH.toFixed(1) + ' vs ' + states[n].sortbarH.toFixed(1));
  }

  /* ---- knock window: buttons present; KNOCK show/hide shifts nothing ---- */
  const winOff = await stage('winOff');
  await page.waitForTimeout(700); // let the seat knock animation settle
  const winOff2 = await page.evaluate(() => window.__probe());
  check('knock window (viewer has knocked): sort buttons still present', winOff2.sortRank && winOff2.sortSuit);
  check('ZERO shift inside the window: hand rect identical with KNOCK shown vs hidden',
    close(winOff2.handTop, states.winOn.handTop) && close(winOff2.handBottom, states.winOn.handBottom),
    'top ' + states.winOn.handTop + '->' + winOff2.handTop + ', bottom ' + states.winOn.handBottom + '->' + winOff2.handBottom);
  check('actions row height identical inside the window (KNOCK shown vs hidden)',
    close(winOff2.actionsH, states.winOn.actionsH), states.winOn.actionsH + ' -> ' + winOff2.actionsH);

  /* ---- functional: real clicks reorder the hand (Ace HIGH) ---- */
  const expectRankIds = [23, 21, 24, 22, 20]; // 2♦ 3♥ Q♣ K♠ A♠
  const expectRankDom = ['2♦', '3♥', 'Q♣', 'K♠', 'A♠'];
  async function clickRank(stateName, label) {
    await stage(stateName);
    await page.evaluate(() => { window.__sent = []; });
    await page.click('#btnSortRank');
    await page.waitForTimeout(120);
    const p = await page.evaluate(() => window.__probe());
    check(label + ': clicking Sort: Rank reorders the hand (Ace after King)',
      JSON.stringify(p.handIds) === JSON.stringify(expectRankIds), p.handIds.join(','));
    check(label + ': the rendered hand matches the sorted order',
      JSON.stringify(p.handDom) === JSON.stringify(expectRankDom), p.handDom.join(' '));
    check(label + ': the sort act was sent with the same order',
      p.sortActs.length === 1 && JSON.stringify(p.sortActs[0].order) === JSON.stringify(expectRankIds),
      JSON.stringify(p.sortActs));
  }
  await clickRank('oppSort', "opponent's turn");
  await clickRank('flipSort', 'flip phase');
  await clickRank('winSort', 'knock window');

  /* ---- functional: Sort: Suit during the arrange phase ---- */
  await stage('arrSuit');
  await page.evaluate(() => { window.__sent = []; });
  await page.click('#btnSortSuit');
  await page.waitForTimeout(120);
  const sp = await page.evaluate(() => window.__probe());
  check('arrange: clicking Sort: Suit reorders the hand (Hearts 2,Q,K,A then Spades K,A, joker last)',
    JSON.stringify(sp.handIds) === JSON.stringify([7, 3, 1, 2, 5, 4, 6]), sp.handIds.join(','));
  check('arrange: the suit sort act was sent with the same order',
    sp.sortActs.length === 1 && JSON.stringify(sp.sortActs[0].order) === JSON.stringify([7, 3, 1, 2, 5, 4, 6]),
    JSON.stringify(sp.sortActs));

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(err => { console.error('geometry-sortgate crashed:', err); process.exit(1); });
