#!/usr/bin/env node
/* Direct-manipulation draw (no Draw / Take buttons):
   - bbDrawTap truth table, extracted from the real client: the tap
     gate is exactly the state in which the old buttons were offered —
     phase 'turn', stage 'draw', viewer's own turn, seat not
     substituted/booted; the pile source mirrors the old buttons
     ('flip' while the flip card is on offer, else 'discard' only for a
     live top when not must-deck).
   - source assertions: the buttons and their labels are gone, the tap
     handlers send the exact acts the buttons sent, the glow is wired
     from the same gate, the rulebook describes the tap.
   - bbFanRowPitch / bbFanPitch units, extracted from the real client:
     the board fan pitch is budgeted per owner row (target 16px on the
     board, 24px in the viewer, floored at 9px whenever that fits, with
     a fitting escape below the floor so a pile can never wrap).
   Run: node scripts/test-drawtap.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
function extract(begin, end) {
  const b = html.indexOf(begin), e = html.indexOf(end);
  if (b < 0 || e < 0) { console.error('FAIL: markers not found: ' + begin); process.exit(1); }
  return html.slice(b, e + end.length);
}

/* ============ bbDrawTap truth table ============ */
{
  const src = extract('/* DRAWTAP-BEGIN', '/* DRAWTAP-END */');
  const { bbDrawTap } = new Function(src + '\nreturn { bbDrawTap };')();
  const seat = over => Object.assign({ name: 'P', substituted: false, booted: false }, over);
  const G = (over, seatOver) => {
    const g = Object.assign({
      phase: 'turn', stage: 'draw', turn: 0, flipAvailable: null,
      discardTop: { id: 9, rank: 7, suit: 'h', joker: false }, discardLive: true, mustDeck: false,
    }, over);
    g.seats = [seat(seatOver), seat({ name: 'Bot' })];
    return g;
  };
  const FLIP = { id: 5, rank: 1, suit: 's', joker: false };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  check('draw stage, live discard: deck live, pile source is discard',
    eq(bbDrawTap(G({}), 0), { deck: 'deck', pile: 'discard' }), JSON.stringify(bbDrawTap(G({}), 0)));
  check('flip card on offer: pile source is flip (post-flip first-player choice)',
    eq(bbDrawTap(G({ flipAvailable: FLIP }), 0), { deck: 'deck', pile: 'flip' }));
  check('must-deck (post knock win): pile tap inert, deck still live',
    eq(bbDrawTap(G({ mustDeck: true }), 0), { deck: 'deck', pile: null }));
  check('dead pile top (discardLive false): pile tap inert, deck still live',
    eq(bbDrawTap(G({ discardLive: false }), 0), { deck: 'deck', pile: null }));
  check('empty pile: pile tap inert, deck still live',
    eq(bbDrawTap(G({ discardTop: null }), 0), { deck: 'deck', pile: null }));
  check("opponent's turn: no draw taps at all", bbDrawTap(G({ turn: 1 }), 0) === null);
  check('act stage (already drew): no draw taps', bbDrawTap(G({ stage: 'act' }), 0) === null);
  check('flip phase: no draw taps (knocking is the interaction there)', bbDrawTap(G({ phase: 'flip' }), 0) === null);
  check('knock window: no draw taps', bbDrawTap(G({ phase: 'window' }), 0) === null);
  check('arrange phase: no draw taps', bbDrawTap(G({ phase: 'arrange' }), 0) === null);
  check('round end: no draw taps', bbDrawTap(G({ phase: 'roundEnd' }), 0) === null);
  check('bot-substituted viewer seat: no draw taps (the bot drives)', bbDrawTap(G({}, { substituted: true }), 0) === null);
  check('booted viewer seat: no draw taps', bbDrawTap(G({}, { booted: true }), 0) === null);
  check('null game tolerated', bbDrawTap(null, 0) === null);
  check('the takeable condition is the old button condition verbatim',
    src.includes('g.discardTop && g.discardLive && !g.mustDeck'));
}

/* ============ fan pitch units (restored with the fan board) ============ */
{
  const src = extract('/* FANPITCH-BEGIN', '/* FANPITCH-END */');
  const { bbFanRowPitch, bbFanPitch } = new Function(src + '\nreturn { bbFanRowPitch, bbFanPitch };')();
  const near = (a, b) => Math.abs(a - b) < 0.01;
  check('fan: a lone short pile gets the full 16px target pitch',
    bbFanPitch(4, 40, 352, 16) === 16 && bbFanPitch(7, 40, 352, 16) === 16);
  check('fan: three 6-card piles share the row at the target (raw 17.1 caps to 16)',
    bbFanRowPitch([6, 6, 6], 28, 352, 16, 6) === 16);
  check('fan: three 10-card piles at 28px card width hold the 9px floor (raw 9.48)',
    near(bbFanRowPitch([10, 10, 10], 28, 352, 16, 6), 256 / 27) && bbFanRowPitch([10, 10, 10], 28, 352, 16, 6) >= 9,
    String(bbFanRowPitch([10, 10, 10], 28, 352, 16, 6)));
  check('fan: a row that cannot fit at 9px dips below the floor — fitting wins, never a wrap',
    near(bbFanRowPitch([10, 10, 10], 28, 300, 16, 6), 204 / 27) && bbFanRowPitch([10, 10, 10], 28, 300, 16, 6) < 9,
    String(bbFanRowPitch([10, 10, 10], 28, 300, 16, 6)));
  check('fan: the hard floor (5px) bounds even absurd densities',
    bbFanRowPitch([40, 40, 40], 40, 352, 16, 6) === 5);
  check('fan: viewer pitch targets 24px (54px cards, one pile per row)',
    bbFanPitch(6, 54, 310, 24) === 24 && bbFanPitch(10, 54, 310, 24) === 24);
  check('fan: degenerate inputs fall back to the target (no piles, one card, no width)',
    bbFanRowPitch([], 40, 352, 16, 6) === 16 && bbFanPitch(1, 40, 352, 16) === 16 && bbFanPitch(6, 40, 0, 16) === 16);
  check('fan: a locked joker costs the row nothing extra (no restart step is budgeted, 2026-12-20)',
    near(bbFanRowPitch([10, 10, 10], 28, 300, 16, 6), 204 / 27) &&
    bbFanRowPitch([5], 40, 352, 16, 0) === 16,
    String(bbFanRowPitch([10, 10, 10], 28, 300, 16, 6)));
  check('fan: fanRow steps every card at the solved pitch — no locked-joker restart',
    html.includes("kids[i].style.marginLeft = (pitch - cardW) + 'px';") &&
    !html.includes("classList.contains('lockedj')"));
  check('fan: renderGame fans the board and staggers adjacent-joker badges',
    html.includes('fanBoardIn(board);') && html.includes("board.querySelectorAll('.pile').forEach(pileEl => bbStaggerTags(pileEl, 2, 14));"));
  check('fan: the viewer fans per pile row and staggers its badges too',
    html.includes('fanBoardIn(body);') && html.includes("body.querySelectorAll('.pile').forEach(pileEl => bbStaggerTags(pileEl, 3, 16));"));
  check('fan: board piles are horizontal fans — 16px default pitch at 40px card width (-(40-16) margin)',
    html.includes('#boardwrap .pile .card{margin-left:-24px;}') &&
    html.includes('#boardwrap .pile .card:first-child{margin-left:0;}'));
  check('fan: viewer piles fan at the 24px default (-(54-24) margin)',
    html.includes('#boardBigBody .pile .card{margin-left:-30px;}') &&
    html.includes('#boardBigBody .pile .card:first-child{margin-left:0;}'));
  check('fan: no vertical column margins remain on board piles',
    !html.includes('.pile .card{margin-top:'));
}

/* ============ source assertions ============ */
check('the Draw from deck button is GONE', !html.includes('Draw from deck'));
check('the Take discard button is GONE', !html.includes('Take discard'));
check('the Take the flip card button is GONE', !html.includes('Take the flip card'));
check('deck stack carries the tap target id', html.includes('class="stackcol" id="deckcol"'));
check('discard stack carries the tap target id', html.includes('class="stackcol" id="discardcol"'));
check('deck tap handler is wired on the stack', html.includes("$('deckcol').onclick"));
check('discard tap handler is wired on the stack', html.includes("$('discardcol').onclick"));
check('deck tap sends the exact act the old button sent',
  html.includes("send({ t: 'act', a: 'draw', source: 'deck' })"));
check('pile tap sends the gated source (discard/flip) as its act',
  html.includes("send({ t: 'act', a: 'draw', source: dtap.pile })"));
check('glow CSS exists in the knock/selection glow family (gold ring + pulse)',
  html.includes('.stackcol.drawtap') && html.includes('@keyframes drawpulse'));
check('renderGame glows the deck from the gate', html.includes("$('deckcol').classList.toggle('drawtap', !!dtap)"));
check('renderGame glows the discard only when its tap would take',
  html.includes("$('discardcol').classList.toggle('drawtap', !!(dtap && dtap.pile))"));
check('pile-picker fan (.playfan) is untouched by the fan restoration',
  html.includes('.playfan .card{margin-left:-21px;}'));
check('rulebook describes the tap (shared with the tutorial RULE BOOK)',
  html.includes("tap the deck, or tap the live discard to take it when it's offered") &&
  html.includes('may tap the flip card to take it, or tap the deck to draw instead'));
check('client marker bumped', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
