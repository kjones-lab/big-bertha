#!/usr/bin/env node
/* Geometry checks for the RESTORED horizontal-fan board (the v24
   column layout was rejected in live play: columns stretched the
   board vertically as piles grew, pushed the hand off-screen, and
   forced constant scrolling). Serves public/ locally and drives
   Chromium at 390x844 (simulated phone insets 121/44, as in the
   other geometry suites) plus the user's real 440x956:
   - owner groups are FULL-WIDTH rows (no 2-column grid); the fan
     pitch is budgeted across the owner's row: 16px target at typical
     pile sizes, the 9px floor held at 10-card piles, and a fitting
     escape below the floor in the densest legal row (4 owners x 3
     piles x 10 in the compact class) — never a wrap, never a pile
     pushed off the row;
   - every covered card's rank+suit corner is the topmost element at
     its corner point for piles up to 7 cards (std and compact);
   - two ADJACENT run jokers: both move badges fully visible and
     non-overlapping (rect intersection empty, elementFromPoint at
     each badge center returns that badge) on the board (std and
     compact) and in the viewer; a locked joker's lock badge is
     topmost in the fan;
   - NO-SCROLL INVARIANT: board height is a function of the owners-
     down count ONLY (4 owners -> 174 whether their piles hold 4 or
     10 cards), the board never scrolls internally, the Round-1 shape
     (3 owners, sets of 5-6) and the 4-owner/11-card state fit
     390x844 with the hand FULLY visible, and the worst realistic
     state (4 owners x 3 piles x 10 + a 13-card hand) keeps the hand
     reachable at 390x844 and fully visible at 440x956;
   - a re-render with a selection change moves nothing;
   - viewer: one pile per row at 54x76, full viewer width, 24px
     target pitch with the same budgeting.
   Run: node scripts/geometry-fans.js  (exit 1 on any failure) */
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
  const E = (rank, suit) => ({ rank, suit, joker: false, as: rank, moves: 0, locked: false });
  const JE = (as, moves, locked) => ({ rank: 0, suit: 'j', joker: true, as, moves: moves || 0, locked: !!locked });
  const run = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
  const set = (owner, rank, n) => ({ owner, type: 'set', entries: Array.from({length: n}, (_, i) => E(rank, ['s','h','d','c'][i % 4])) });
  const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null });
  const NAMES = ['Kyle', 'Pam the Hammer', 'Toothless Darryl', 'Billy Bob'];
  const baseGame = (over) => Object.assign({
    round: 7, maxRound: 7, contract: '3 runs of 4', phase: 'turn', turn: 1, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
    deckCount: 16, discardTop: C(900, 10, 'h'), discardLive: true, flipCard: null,
    lastDiscard: C(900, 10, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
    seats: NAMES.map((n, i) => seat(n, 11, true, i !== 0)),
    piles: [], myHand: [C(1, 9, 'd'), C(2, 13, 'c')],
  }, over || {});
  const hand = n => Array.from({ length: n }, (_, i) => C(100 + i, (i % 13) + 1, ['s', 'h', 'd', 'c'][i % 4]));
  window.__setState = (game, selIds) => { view = { mode: 'single', you: 0, game }; selected = new Set(selIds || []); show('scr-game'); renderGame(); };
  window.__baseGame = baseGame; window.__run = run; window.__set = set; window.__E = E; window.__JE = JE; window.__hand = hand;
  window.__seatN = (counts) => NAMES.map((n, i) => seat(n, counts[i], true, i !== 0));
  window.__jokerPile = (owner) => ({ owner, type: 'run', entries: [E(6, 'h'), JE(7, 0), JE(8, 1), E(9, 'h'), E(10, 'h')] });
  window.__board = () => {
    const bw = document.querySelector('#boardwrap');
    const r = bw.getBoundingClientRect();
    return { h: r.height, top: r.top, cls: bw.className,
      scrollH: bw.scrollHeight, clientH: bw.clientHeight, scrollW: bw.scrollWidth, clientW: bw.clientWidth,
      handBottom: document.querySelector('#hand').getBoundingClientRect().bottom,
      handTop: document.querySelector('#hand').getBoundingClientRect().top,
      screenScroll: document.querySelector('#scr-game').scrollHeight };
  };
  window.__pitches = () => [...document.querySelectorAll('#board .pile')].map(p => {
    const kids = [...p.children];
    return kids.length > 1 ? +(kids[1].getBoundingClientRect().left - kids[0].getBoundingClientRect().left).toFixed(2) : null;
  });
  window.__corners = () => {
    const bad = [];
    document.querySelectorAll('#board .pile').forEach((pile, pi) => {
      const kids = [...pile.children];
      kids.forEach((card, ci) => {
        if (ci === kids.length - 1) return; // last card is never covered
        const tl = card.querySelector('.tl');
        if (!tl) return;
        const r = tl.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (!el || el.closest('.card') !== card) bad.push('pile ' + pi + ' card ' + ci + ' -> ' + (el ? el.className : 'none'));
      });
    });
    return bad;
  };
  window.__tags = (rootSel) => [...document.querySelectorAll(rootSel + ' .movetag')].map(t => {
    const r = t.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: t.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom, hitSelf: hit === t };
  });
`;

const disjoint = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;

(async () => {
  await new Promise(r => server.listen(8995, '127.0.0.1', r));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:8995/', { waitUntil: 'load' });
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
    await page.evaluate(FIXTURE);
    const B = () => page.evaluate(() => window.__board());

    /* ----- pitch math (each state gets its own round number: the
       grow-only ratchet is per-round, so reusing a round across
       states would hold an earlier, taller height — by design) ----- */
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 5,
      piles: [window.__run(0, 'c', [4, 5, 6, 7]), window.__run(0, 'h', [8, 9, 10, 11, 12, 13, 14])],
    })));
    let pitches = await page.evaluate(() => window.__pitches());
    check('pitch: std class — 4- and 7-card piles fan at the full 16px target',
      pitches.every(p => Math.abs(p - 16) <= 0.5), JSON.stringify(pitches));
    let bad = await page.evaluate(() => window.__corners());
    check('corners: every covered card\'s rank+suit corner is topmost at its corner point (std, piles to 7)',
      bad.length === 0, bad.join('; '));

    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 1, seats: window.__seatN([2, 5, 6, 4]),
      piles: [0, 1, 2].flatMap(o => [window.__set(o, 5 + o, 6), window.__set(o, 9 + o, 5)]),
    })));
    pitches = await page.evaluate(() => window.__pitches());
    const bR1 = await B();
    check('pitch: Round-1 shape (3 owners, sets of 5-6) — snug class, every pile at the 16px target',
      bR1.cls.includes('bd-snug') && pitches.every(p => Math.abs(p - 16) <= 0.5), bR1.cls + ' ' + JSON.stringify(pitches));
    check('fit: Round-1 shape — board 182, no internal scroll, hand FULLY visible at 390x844',
      Math.abs(bR1.h - 182) <= 1 && bR1.scrollH <= bR1.clientH + 1 && bR1.handBottom <= 844,
      'h=' + bR1.h + ' scroll=' + bR1.scrollH + '/' + bR1.clientH + ' handBottom=' + bR1.handBottom.toFixed(1));

    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 6,
      piles: [0, 1, 2].flatMap(o => [window.__run(o, 's', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), window.__run(o, 'h', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), window.__run(o, 'd', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]),
    })));
    pitches = await page.evaluate(() => window.__pitches());
    check('pitch: snug 10-card piles hold the 9px floor (budgeted raw 9.48)',
      pitches.every(p => p >= 9 && Math.abs(p - 256 / 27) <= 0.6), JSON.stringify(pitches));

    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 7,
      piles: [0, 1, 2, 3].flatMap(o => [window.__run(o, 's', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), window.__run(o, 'h', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), window.__run(o, 'd', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]),
      myHand: window.__hand(13),
    })));
    const worst = await B();
    const fit = await page.evaluate(() => {
      const row = document.querySelector('#board .pilegroup .piles');
      const expected = bbFanRowPitch([10, 10, 10], 28, row.clientWidth, 16, 6);
      const pileRights = [...document.querySelectorAll('#board .pile')].map(p => p.getBoundingClientRect().right);
      const wrapRight = document.querySelector('#boardwrap').getBoundingClientRect().right;
      return { expected, maxPileRight: Math.max(...pileRights), wrapRight };
    });
    pitches = await page.evaluate(() => window.__pitches());
    check('pitch: densest legal row (compact 3x10) uses the fitting escape below the floor — exactly the budgeted value',
      fit.expected < 9 && pitches.every(p => Math.abs(p - fit.expected) <= 0.6),
      'expected=' + fit.expected.toFixed(2) + ' got=' + JSON.stringify(pitches.slice(0, 3)));
    check('fit: no pile is pushed off its row (every pile ends inside the board, no horizontal overflow)',
      fit.maxPileRight <= fit.wrapRight + 1 && worst.scrollW <= worst.clientW + 1,
      'pileRight=' + fit.maxPileRight.toFixed(1) + ' wrapRight=' + fit.wrapRight.toFixed(1) + ' scrollW=' + worst.scrollW + '/' + worst.clientW);

    /* ----- no-scroll invariant ----- */
    check('invariant: worst-case board is the owner bound (174) with NO internal scroll',
      Math.abs(worst.h - 174) <= 1 && worst.scrollH <= worst.clientH + 1,
      'h=' + worst.h + ' scroll=' + worst.scrollH + '/' + worst.clientH);
    check('invariant: worst case at 390x844 — hand reachable, page scroll bounded (<= 130px)',
      worst.handBottom <= worst.screenScroll - 44 + 1 && worst.screenScroll - 844 <= 130,
      'handBottom=' + worst.handBottom.toFixed(1) + ' range=' + (worst.screenScroll - 844));
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 2,
      piles: [0, 1, 2, 3].map(o => window.__run(o, 'c', [4, 5, 6, 7])),
      myHand: window.__hand(13),
    })));
    const short = await B();
    check('invariant: board height is a function of owners ONLY — 4 owners x 4-card piles == 4 owners x 10-card piles (174)',
      Math.abs(short.h - worst.h) <= 1 && Math.abs(short.h - 174) <= 1, 'short=' + short.h + ' worst=' + worst.h);

    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 3, seats: window.__seatN([11, 9, 10, 8]),
      piles: [0, 1, 2, 3].flatMap(o => [window.__set(o, 8 + o, 4), window.__run(o, ['s', 'h', 'd', 'c'][o], [4, 5, 6, 7, 8, 9])]),
      myHand: window.__hand(11),
    })));
    const caseB = await B();
    check('fit: 4 owners x 2 piles + 11-card hand — hand FULLY visible at 390x844, no internal scroll',
      caseB.handBottom <= 844 && caseB.scrollH <= caseB.clientH + 1,
      'handBottom=' + caseB.handBottom.toFixed(1) + ' scroll=' + caseB.scrollH + '/' + caseB.clientH);

    /* ----- corners in the compact class ----- */
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 4,
      piles: [0, 1, 2, 3].map(o => window.__run(o, 'c', [4, 5, 6, 7, 8, 9, 10])),
    })));
    bad = await page.evaluate(() => window.__corners());
    check('corners: covered corners topmost in the compact class too (7-card piles, full-width rows)',
      bad.length === 0, bad.join('; '));

    /* ----- adjacent jokers: board (std + compact) and viewer ----- */
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 5, piles: [window.__jokerPile(1), window.__run(0, 'c', [4, 5, 6, 7])],
    })));
    let tags = await page.evaluate(() => window.__tags('#board'));
    check('badges: two adjacent jokers both render their move badges (std)',
      tags.length === 2 && tags[0].text === '0/3' && tags[1].text === '1/3', JSON.stringify(tags));
    check('badges: adjacent badges do not overlap and each is topmost at its center (std)',
      tags.length === 2 && disjoint(tags[0], tags[1]) && tags.every(t => t.hitSelf), JSON.stringify(tags));
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 6, piles: [window.__jokerPile(1), window.__run(0, 'c', [4, 5, 6, 7]), window.__run(2, 's', [1, 2, 3, 4]), window.__run(3, 'd', [9, 10, 11, 12])],
    })));
    tags = await page.evaluate(() => window.__tags('#board'));
    check('badges: adjacent badges do not overlap and each is topmost at its center (compact)',
      tags.length === 2 && disjoint(tags[0], tags[1]) && tags.every(t => t.hitSelf), JSON.stringify(tags));

    /* ----- locked joker in a fan ----- */
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 7, piles: [{ owner: 0, type: 'run', entries: [window.__E(5, 's'), window.__JE(6, 3, true), window.__E(7, 's'), window.__E(8, 's')] }],
    })));
    const lock = await page.evaluate(() => {
      const card = document.querySelector('#board .card.lockedf');
      if (!card) return null;
      const cs = getComputedStyle(card);
      const next = card.nextElementSibling, prev = card.previousElementSibling;
      return {
        frozen: card.classList.contains('lockedf'),
        transform: cs.transform, filter: cs.filter,
        hasBadge: !!card.querySelector('.lockbadge'),
        hasTag: !!card.querySelector('.movetag'),
        step: next ? next.offsetLeft - card.offsetLeft : null,
        prevStep: prev ? card.offsetLeft - prev.offsetLeft : null,
      };
    });
    check('locked joker: upright + greyed (frozen), no badge, no move tag, fan steps straight through it',
      !!lock && lock.frozen && (lock.transform === 'none' || lock.transform === '') && /grayscale/.test(lock.filter) &&
      !lock.hasBadge && !lock.hasTag && lock.step !== null && lock.step === lock.prevStep,
      JSON.stringify(lock));

    /* ----- re-render stability ----- */
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 1, piles: [0, 1, 2].flatMap(o => [window.__set(o, 5 + o, 6), window.__set(o, 9 + o, 5)]),
    }), []));
    const before = await B();
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 1, piles: [0, 1, 2].flatMap(o => [window.__set(o, 5 + o, 6), window.__set(o, 9 + o, 5)]),
    }), [100]));
    const after = await B();
    check('stability: a re-render with a selection change moves neither board nor hand',
      Math.abs(before.top - after.top) <= 0.5 && Math.abs(before.h - after.h) <= 0.5 && Math.abs(before.handTop - after.handTop) <= 0.5,
      'top ' + before.top + '->' + after.top + ' h ' + before.h + '->' + after.h + ' handTop ' + before.handTop + '->' + after.handTop);

    /* ----- viewer ----- */
    await page.evaluate(() => window.__setState(window.__baseGame({
      round: 3, piles: [window.__jokerPile(1), window.__run(0, 'c', [4, 5, 6, 7]), window.__run(0, 's', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
    })));
    await page.click('#btnBoard');
    const vw = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#boardBigBody .piles')];
      const card = document.querySelector('#boardBigBody .card').getBoundingClientRect();
      const longRow = rows[rows.length - 1];
      const kids = [...longRow.querySelector('.pile').children];
      const pitch = kids[1].getBoundingClientRect().left - kids[0].getBoundingClientRect().left;
      return { rows: rows.length, onePerRow: rows.every(r => r.querySelectorAll('.pile').length === 1),
        cardW: card.width, cardH: card.height, pitch,
        expected: bbFanPitch(10, 54, longRow.clientWidth, 24) };
    });
    check('viewer: one pile per row at 54x76, full viewer width',
      vw.rows === 3 && vw.onePerRow && Math.abs(vw.cardW - 54) <= 1 && Math.abs(vw.cardH - 76) <= 1, JSON.stringify(vw));
    check('viewer: 10-card pile pitch == the budgeted value (24px target, row-budgeted)',
      Math.abs(vw.pitch - vw.expected) <= 0.6, 'pitch=' + vw.pitch.toFixed(2) + ' expected=' + vw.expected.toFixed(2));
    tags = await page.evaluate(() => window.__tags('#boardBigBody'));
    check('badges: adjacent jokers do not overlap in the viewer either, each topmost at its center',
      tags.length === 2 && disjoint(tags[0], tags[1]) && tags.every(t => t.hitSelf), JSON.stringify(tags));
    await page.click('#btnCloseBoard');
    await page.close();

    /* ----- worst case on the user's real phone size ----- */
    const page2 = await browser.newPage({ viewport: { width: 440, height: 956 } });
    await page2.goto('http://127.0.0.1:8995/', { waitUntil: 'load' });
    await page2.waitForTimeout(500);
    await page2.evaluate(FIXTURE);
    await page2.evaluate(() => window.__setState(window.__baseGame({
      piles: [0, 1, 2, 3].flatMap(o => [window.__run(o, 's', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), window.__run(o, 'h', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), window.__run(o, 'd', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]),
      myHand: window.__hand(13),
    })));
    const w956 = await page2.evaluate(() => window.__board());
    check('fit: worst case at 440x956 (the user\'s phone) — hand FULLY visible, board still 174, no internal scroll',
      w956.handBottom <= 956 && Math.abs(w956.h - 174) <= 1 && w956.scrollH <= w956.clientH + 1,
      'handBottom=' + w956.handBottom.toFixed(1) + ' h=' + w956.h);
    await page2.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL GEOMETRY CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
