#!/usr/bin/env node
/* Direct-manipulation draw (no Draw / Take buttons) + wide board fan:
   - bbDrawTap truth table, extracted from the real client: the tap
     gate is exactly the state in which the old buttons were offered —
     phase 'turn', stage 'draw', viewer's own turn, seat not
     substituted/booted; the pile source mirrors the old buttons
     ('flip' while the flip card is on offer, else 'discard' only for a
     live top when not must-deck).
   - bbFanPitch units: 17px board / 24px viewer target pitch for short
     piles, progressive compression so a pile always fits its column,
     8px floor whenever that fits, fit-first below it.
   - source assertions: the buttons and their labels are gone, the tap
     handlers send the exact acts the buttons sent, the glow is wired
     from the same gate, the rulebook describes the tap.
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

/* ============ bbFanPitch / bbFanRowPitch units ============ */
{
  const b = html.indexOf('function bbFanRowPitch');
  const e = html.indexOf('function fanRow');
  if (b < 0 || e < 0) { console.error('FAIL: FANPITCH functions not found'); process.exit(1); }
  const { bbFanPitch, bbFanRowPitch } = new Function(html.slice(b, e) + '\nreturn { bbFanPitch, bbFanRowPitch };')();
  const near = (a, b) => Math.abs(a - b) < 0.01;

  check('single card: max pitch (no fan needed)', bbFanPitch(1, 40, 170, 17) === 17);
  check('board 4 cards: full 17px pitch', near(bbFanPitch(4, 40, 170, 17), 17));
  check('board 6 cards: full 17px pitch', near(bbFanPitch(6, 40, 170, 17), 17));
  check('board 7 cards: still 17px (raw 21.7 capped)', near(bbFanPitch(7, 40, 170, 17), 17));
  check('board 12 cards: compressed to fit the column', near(bbFanPitch(12, 40, 170, 17), 130 / 11),
    bbFanPitch(12, 40, 170, 17).toFixed(2));
  check('board 12 cards: total width equals the column', near(40 + 11 * bbFanPitch(12, 40, 170, 17), 170));
  check('viewer 4 cards: full 24px pitch', near(bbFanPitch(4, 54, 360, 24), 24));
  check('viewer 12 cards: 24px pitch holds (raw 27.8 capped)', near(bbFanPitch(12, 54, 360, 24), 24));
  check('viewer 20 cards: compressed to fit', near(bbFanPitch(20, 54, 360, 24), 306 / 19),
    bbFanPitch(20, 54, 360, 24).toFixed(2));
  check('pitch never drops a fittable pile below the 8px floor',
    bbFanPitch(17, 40, 170, 17) >= 8 && near(bbFanPitch(17, 40, 170, 17), 130 / 16));
  check('absurdly long pile: fitting beats the floor (pitch < 8 but pile fits)',
    bbFanPitch(30, 40, 170, 17) < 8 && 40 + 29 * bbFanPitch(30, 40, 170, 17) <= 170.01);
  check('extreme pile: hard floor of 4px', bbFanPitch(100, 40, 170, 17) === 4);
  check('hidden / zero layout width: max pitch stands (CSS default)', bbFanPitch(6, 40, 0, 17) === 17);

  /* row budgeting: piles sharing an owner row split its width, so a
     group that fit on one line still fits on one line (board heights
     are untouched by the fan) */
  check('row of set(3)+run(4): raw 17.2 caps at the full 17px pitch',
    near(bbFanRowPitch([3, 4], 40, 172, 17, 6), 17));
  check('row of set(4)+run(6): shared pitch 10.75 fits the row exactly on one line',
    near(bbFanRowPitch([4, 6], 40, 172, 17, 6), 10.75) &&
    near(2 * 40 + (3 + 5) * bbFanRowPitch([4, 6], 40, 172, 17, 6) + 6, 172));
  check('row of three 5-card piles: below the floor, clamped to the 4px hard floor',
    bbFanRowPitch([5, 5, 5], 40, 172, 17, 6) === 4);
  check('viewer row of one 12-card run: compresses to the row width',
    near(bbFanRowPitch([12], 54, 310, 24, 10), (310 - 54) / 11));
  check('a row of single cards needs no pitch', bbFanRowPitch([1, 1], 40, 172, 17, 6) === 17);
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
check('board fan CSS is the wide 17px pitch with no separate set fan',
  html.includes('.pile .card{margin-left:-23px;}') && !html.includes('.pile.set .card{'));
check('viewer fan CSS is the wide 24px pitch', html.includes('#boardBigBody .pile .card{margin-left:-30px;}'));
check('fan is applied in both render paths', (html.match(/fanBoardIn\(/g) || []).length >= 3,
  'occurrences=' + (html.match(/fanBoardIn\(/g) || []).length);
check('pile-picker fan (.playfan) is untouched by the widening',
  html.includes('.playfan .card{margin-left:-21px;}'));
check('rulebook describes the tap (shared with the tutorial RULE BOOK)',
  html.includes("tap the deck, or tap the live discard to take it when it's offered") &&
  html.includes('may tap the flip card to take it, or tap the deck to draw instead'));
check('client marker bumped', html.includes('bertha-client: select-laydown-v23-discardfix'));
check('service-worker cache bumped to bertha-shell-v24', sw.includes("const CACHE = 'bertha-shell-v24';"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
