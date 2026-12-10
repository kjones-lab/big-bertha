#!/usr/bin/env node
/* Geometry checks for the COLUMN board layout (approved layout A,
   replacing the horizontal fan). Serves public/ locally and drives
   Chromium at 390x844 with staged Round-7-style states:
   - every pile is a vertical column: consecutive card tops differ by
     exactly the pitch (28px board / 33px viewer), the column span is
     card-height + (n-1)*pitch, the pitch NEVER compresses — a 10-card
     run keeps the full 28px;
   - every covered natural card's rank+suit corner (.tl) is fully
     exposed: its bottom edge sits above the next card's top, and the
     corner's center point hit-tests to that card;
   - a run with two ADJACENT jokers (the user's live report): both
     move badges render, each fully visible and topmost at its center,
     in separate strips — the rects never overlap;
   - a covered LOCKED joker still reads as locked: its lock badge sits
     in the visual top strip of the upside-down card, topmost at its
     center;
   - board stability: top edge pinned under the seats in empty and
     loaded states; re-rendering the same state (incl. a selection
     change) moves neither the board nor the hand;
   - tall boards: a monster state (4 owners x 3 piles x 10 cards)
     stops at the 48% cap and scrolls internally, the hand stays
     reachable via the screen scroll; one-owner and four-owner states
     have no horizontal overflow;
   - the full-screen viewer renders the same columns at 54x76.
   Run: node scripts/geometry-columns.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('/home/hatch/workspace/dev-tools/node_modules/playwright');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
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
const near = (a, b, tol) => Math.abs(a - b) <= (tol == null ? 1 : tol);

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const E = (rank, suit) => ({ rank, suit, joker: false, as: rank, moves: 0, locked: false });
  const JE = (as, moves, locked) => ({ rank: 0, suit: 'j', joker: true, as, moves: moves || 0, locked: !!locked });
  const run = (owner, suit, ranks) => ({ owner, type: 'run', entries: ranks.map(r => E(r, suit)) });
  const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [], substituted: false });
  const NAMES = ['Kyle', 'Betsy Bear', 'Toothless Darryl', 'Tammy Two-Shoes'];
  const baseGame = (over) => Object.assign({
    round: 7, maxRound: 7, contract: '3 runs of 4', phase: 'turn', turn: 1, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 0,
    deckCount: 16, discardTop: C(900, 10, 'h'), discardLive: true, flipCard: null,
    lastDiscard: C(900, 10, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
    seats: NAMES.map((n, i) => seat(n, 11, i < 2, i !== 0)),
    piles: [], myHand: [C(1, 9, 'd'), C(2, 13, 'c')],
  }, over || {});
  // Round 7: two owners down with 3 runs each (incl. the adjacent-joker
  // run and a 10-card run), plus a third owner with a covered LOCKED joker.
  const r7 = () => baseGame({ piles: [
    run(0, 'c', [4, 5, 6, 7]),
    run(0, 'c', [8, 9, 10, 11]),
    run(0, 's', [11, 12, 13, 1]),
    { owner: 1, type: 'run', entries: [E(6, 'h'), JE(7, 0), JE(8, 1), E(9, 'h'), E(10, 'h')] },
    run(1, 'd', [2, 3, 4, 5]),
    run(1, 's', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
    { owner: 2, type: 'run', entries: [E(10, 'c'), JE(11, 3, true), E(12, 'c'), E(13, 'c')] },
  ]});
  window.__setState = (game, selIds) => { view = { mode: 'single', you: 0, game }; selected = new Set(selIds || []); show('scr-game'); renderGame(); };
  window.__r7 = r7; window.__baseGame = baseGame; window.__run = run; window.__E = E;
  window.__frame = () => {
    const bw = document.querySelector('#boardwrap');
    const seats = document.querySelector('#seats').getBoundingClientRect();
    const hand = document.querySelector('#hand').getBoundingClientRect();
    const scr = document.querySelector('#scr-game');
    const r = bw.getBoundingClientRect();
    return { boardTop: r.top, boardH: r.height, boardBottom: r.bottom, seatsBottom: seats.bottom,
      handTop: hand.top, handBottom: hand.bottom, boardScroll: bw.scrollHeight, boardClient: bw.clientHeight,
      wrapSW: bw.scrollWidth, wrapCW: bw.clientWidth, docSW: document.documentElement.scrollWidth,
      screenScroll: scr.scrollHeight };
  };
  // scroll the board wrap so a pile sits inside its visible region
  window.__focusPile = (pileEl) => {
    const bw = document.querySelector('#boardwrap');
    const y = pileEl.getBoundingClientRect().top - bw.getBoundingClientRect().top + bw.scrollTop;
    bw.scrollTop = Math.max(0, y - 10);
  };
  window.__pileGeom = (pileEl) => {
    const cards = [...pileEl.children];
    const rects = cards.map(c => c.getBoundingClientRect());
    const out = { n: cards.length, width: pileEl.getBoundingClientRect().width,
      pitches: [], span: rects.length ? rects[rects.length - 1].bottom - rects[0].top : 0,
      corners: [], badges: [], lock: null,
      coveredNaturals: cards.filter((c, i) => i < cards.length - 1 && c.querySelector('.tl')).length };
    for (let i = 1; i < rects.length; i++) out.pitches.push(rects[i].top - rects[i - 1].top);
    cards.forEach((c, i) => {
      const tl = c.querySelector('.tl');
      if (tl && i < cards.length - 1) {
        const tr = tl.getBoundingClientRect();
        const hit = document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2);
        out.corners.push({ exposed: tr.bottom <= rects[i + 1].top + 1, topmost: hit === c || c.contains(hit) });
      }
      const tag = c.querySelector('.movetag');
      if (tag) {
        const tr = tag.getBoundingClientRect(), cr = rects[i];
        const hit = document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2);
        out.badges.push({ text: tag.textContent, top: tr.top, bottom: tr.bottom, left: tr.left, right: tr.right,
          cardTop: cr.top, cardRight: cr.right, cardLeft: cr.left, topmost: hit === tag });
      }
      const lb = c.querySelector('.lockbadge');
      if (lb) {
        const br = lb.getBoundingClientRect(), cr = rects[i];
        const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
        out.lock = { top: br.top, bottom: br.bottom, right: br.right, cardTop: cr.top, cardRight: cr.right, topmost: hit === lb };
      }
    });
    return out;
  };
`;

(async () => {
  await new Promise(r => server.listen(8989, '127.0.0.1', r));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:8989/', { waitUntil: 'load' });
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
    await page.evaluate(FIXTURE);

    /* ---------- phase 1: stability — top pinned, re-render moves nothing ---------- */
    await page.evaluate(() => window.__setState(window.__baseGame({ round: 7, piles: [] })));
    const empty = await page.evaluate(() => window.__frame());
    check('empty board: base height 140, top anchored under the seats', near(empty.boardH, 140) && near(empty.boardTop - empty.seatsBottom, 6, 2),
      'h=' + empty.boardH + ' gap=' + (empty.boardTop - empty.seatsBottom).toFixed(1));
    await page.evaluate(() => window.__setState(window.__r7()));
    const f1 = await page.evaluate(() => window.__frame());
    console.log('  R7: board h=' + f1.boardH.toFixed(0) + ' top=' + f1.boardTop.toFixed(1) + ' scroll=' + f1.boardScroll + '/' + f1.boardClient + ' hand=' + f1.handTop.toFixed(0) + '..' + f1.handBottom.toFixed(0));
    check('R7: board top edge did not move when the columns loaded', near(f1.boardTop, empty.boardTop), 'top=' + f1.boardTop.toFixed(1));
    check('R7: board grew past its base to fit the columns', f1.boardH > 300, 'h=' + f1.boardH.toFixed(0));
    await page.evaluate(() => window.__setState(window.__r7(), [1])); // same state + a selection
    const f2 = await page.evaluate(() => window.__frame());
    check('R7: re-render + selection change moves neither board nor hand',
      near(f2.boardTop, f1.boardTop, 0.6) && near(f2.boardH, f1.boardH, 0.6) && near(f2.handTop, f1.handTop, 0.6) && near(f2.handBottom, f1.handBottom, 0.6),
      'board ' + f1.boardTop + '/' + f1.boardH.toFixed(0) + ' -> ' + f2.boardTop + '/' + f2.boardH.toFixed(0) + ', hand ' + f1.handTop.toFixed(0) + ' -> ' + f2.handTop.toFixed(0));
    check('R7: no horizontal overflow (board wrap or document)', f1.wrapSW <= f1.wrapCW + 1 && f1.docSW <= 391,
      'wrap ' + f1.wrapSW + '/' + f1.wrapCW + ' doc ' + f1.docSW);

    /* ---------- phase 2: per-pile column geometry ---------- */
    const pileCount = await page.evaluate(() => document.querySelectorAll('#board .pile').length);
    check('R7: all 7 piles render', pileCount === 7, 'piles=' + pileCount);
    const geoms = [];
    for (let i = 0; i < pileCount; i++) {
      geoms.push(await page.evaluate((idx) => {
        const pile = document.querySelectorAll('#board .pile')[idx];
        window.__focusPile(pile);
        return window.__pileGeom(pile);
      }, i));
      await page.waitForTimeout(40);
    }
    geoms.forEach((g, i) => {
      check('pile ' + i + ' (' + g.n + ' cards): every step is exactly the 28px pitch — no compression',
        g.pitches.every(p => near(p, 28, 0.6)), 'pitches=' + g.pitches.map(p => p.toFixed(1)).join(','));
      check('pile ' + i + ': column span is 56 + (n-1)*28 and the pile is one card wide',
        near(g.span, 56 + (g.n - 1) * 28) && near(g.width, 40), 'span=' + g.span.toFixed(1) + ' w=' + g.width.toFixed(1));
      check('pile ' + i + ': every covered natural card\'s corner is fully exposed and topmost at its center (jokers are vouched by their badges)',
        g.corners.length === g.coveredNaturals && g.corners.every(c => c.exposed && c.topmost),
        JSON.stringify(g.corners));
    });
    const adj = geoms[3]; // Betsy's run with two adjacent jokers
    check('adjacent jokers: both move badges render (0/3 and 1/3)', adj.badges.length === 2 && adj.badges[0].text === '0/3' && adj.badges[1].text === '1/3',
      JSON.stringify(adj.badges.map(b => b.text)));
    check('adjacent jokers: each badge is fully inside its card and topmost at its center',
      adj.badges.every(b => b.topmost && b.left >= b.cardLeft - 0.5 && b.right <= b.cardRight + 0.5 && b.top >= b.cardTop - 0.5),
      JSON.stringify(adj.badges));
    check('adjacent jokers: the badges sit in separate strips — their rects never overlap',
      adj.badges.length === 2 && adj.badges[0].bottom <= adj.badges[1].top,
      adj.badges.map(b => b.top.toFixed(0) + '..' + b.bottom.toFixed(0)).join(' vs '));
    const locked = geoms[6]; // Toothless's run with the covered locked joker
    check('locked joker: the lock badge renders on the covered joker', !!locked.lock, JSON.stringify(locked.lock));
    check('locked joker: badge sits in the VISUAL top strip (top-right) of the upside-down card',
      !!locked.lock && locked.lock.top >= locked.lock.cardTop - 1 && locked.lock.bottom <= locked.lock.cardTop + 28 + 1 && locked.lock.right <= locked.lock.cardRight + 1,
      JSON.stringify(locked.lock));
    check('locked joker: badge is topmost at its center — a covered locked joker reads as locked', !!locked.lock && locked.lock.topmost);

    /* ---------- phase 3: one owner — fits with no internal scroll, no overflow ---------- */
    await page.evaluate(() => window.__setState(window.__baseGame({ round: 5, piles: [
      window.__run(0, 'c', [4, 5, 6, 7]), window.__run(0, 'h', [8, 9, 10, 11]), window.__run(0, 's', [11, 12, 13, 1]),
    ] })));
    const one = await page.evaluate(() => window.__frame());
    console.log('  one owner: board h=' + one.boardH.toFixed(0) + ' scroll=' + one.boardScroll + '/' + one.boardClient);
    check('one owner: board fits its columns with NO internal scrolling', one.boardScroll <= one.boardClient + 1,
      'scroll=' + one.boardScroll + ' client=' + one.boardClient);
    check('one owner: no horizontal overflow', one.wrapSW <= one.wrapCW + 1 && one.docSW <= 391, 'wrap ' + one.wrapSW + '/' + one.wrapCW + ' doc ' + one.docSW);

    /* ---------- phase 4: monster board — cap + internal scroll, hand reachable ---------- */
    await page.evaluate(() => {
      const piles = [];
      [0, 1, 2, 3].forEach(o => { for (let k = 0; k < 3; k++) piles.push(window.__run(o, ['s', 'h', 'd', 'c'][(o + k) % 4], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])); });
      window.__setState(window.__baseGame({ round: 6, piles }));
    });
    const mon = await page.evaluate(() => window.__frame());
    console.log('  monster: board h=' + mon.boardH.toFixed(0) + ' scroll=' + mon.boardScroll + '/' + mon.boardClient + ' hand bottom=' + mon.handBottom.toFixed(0) + ' screen scroll=' + mon.screenScroll);
    check('monster: board stops at the 48% cap', near(mon.boardH, Math.round(844 * 0.48), 2), 'h=' + mon.boardH.toFixed(0));
    check('monster: beyond the cap the board scrolls internally', mon.boardScroll > mon.boardClient + 100, mon.boardScroll + ' vs ' + mon.boardClient);
    check('monster: hand fully reachable inside the scrollable screen', mon.handBottom <= mon.screenScroll - 44 + 1,
      'hand bottom=' + mon.handBottom.toFixed(0) + ' content bottom=' + (mon.screenScroll - 44));
    check('monster: no horizontal overflow with four owners down', mon.wrapSW <= mon.wrapCW + 1 && mon.docSW <= 391,
      'wrap ' + mon.wrapSW + '/' + mon.wrapCW + ' doc ' + mon.docSW);

    /* ---------- phase 5: the full-screen viewer renders the same columns ---------- */
    await page.evaluate(() => window.__setState(window.__r7()));
    await page.click('#btnBoard');
    await page.waitForTimeout(200);
    const vCount = await page.evaluate(() => document.querySelectorAll('#boardBigBody .pile').length);
    check('viewer: all 7 piles render', vCount === 7, 'piles=' + vCount);
    const vGeoms = [];
    for (let i = 0; i < vCount; i++) {
      vGeoms.push(await page.evaluate((idx) => {
        const pile = document.querySelectorAll('#boardBigBody .pile')[idx];
        pile.scrollIntoView({ block: 'center' });
        return window.__pileGeom(pile);
      }, i));
      await page.waitForTimeout(60);
    }
    vGeoms.forEach((g, i) => {
      check('viewer pile ' + i + ' (' + g.n + ' cards): every step is exactly the 33px pitch, span 76 + (n-1)*33',
        g.pitches.every(p => near(p, 33, 0.6)) && near(g.span, 76 + (g.n - 1) * 33) && near(g.width, 54),
        'pitches=' + g.pitches.map(p => p.toFixed(1)).join(',') + ' span=' + g.span.toFixed(1) + ' w=' + g.width.toFixed(1));
      check('viewer pile ' + i + ': every covered natural card\'s corner is fully exposed and topmost',
        g.corners.length === g.coveredNaturals && g.corners.every(c => c.exposed && c.topmost), JSON.stringify(g.corners));
    });
    const vAdj = vGeoms[3];
    check('viewer adjacent jokers: both badges visible, topmost, non-overlapping',
      vAdj.badges.length === 2 && vAdj.badges.every(b => b.topmost) && vAdj.badges[0].bottom <= vAdj.badges[1].top,
      JSON.stringify(vAdj.badges.map(b => b.text)));
    const vLock = vGeoms[6];
    check('viewer locked joker: badge in the visual top strip and topmost',
      !!vLock.lock && vLock.lock.top >= vLock.lock.cardTop - 1 && vLock.lock.bottom <= vLock.lock.cardTop + 33 + 1 && vLock.lock.topmost,
      JSON.stringify(vLock.lock));
    await page.click('#btnCloseBoard');
    await page.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL GEOMETRY CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
