#!/usr/bin/env node
/* Automated checks for the hand-clipping fix and its successors: the
   player's hand was pushed off the bottom of the screen because
   #boardwrap had a 170px min-height floor inside a fixed-height flex
   column — when the fixed rows plus that floor exceeded the viewport,
   the LAST item (the hand) overflowed. The board is now STABLE and
   GROW-ONLY (height set explicitly by sizeBoard in the render path;
   geometric proof in scripts/geometry-board.js), every row is flex:none,
   and the hand keeps its bottom safe-area clearance. This suite pins the
   CSS rules. Run: node scripts/test-handfit.js  (exit 1 on any failure) */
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
function rule(selectorRe) {
  const m = html.match(selectorRe);
  return m ? m[0] : '';
}

const boardRule = rule(/#boardwrap\{[^}]*\}/);
check('#boardwrap is flex:none — no longer the flex shock absorber (grow-only board: height set by sizeBoard)',
  boardRule.includes('flex:none') && !boardRule.includes('flex:1') && !boardRule.includes('min-height:0'), boardRule);
check('#boardwrap does NOT scroll internally (owner-bounded height: overflow hidden, never overflow-y:auto)',
  boardRule.includes('overflow:hidden') && !boardRule.includes('overflow-y:auto'));
check('#boardwrap no longer has the 170px floor', !boardRule.includes('min-height:170px'));

const fixedRule = rule(/#topbar,#contractLabel,#seats,#coach,#windowbar,#midrow,#actions,#handwrap,#boardwrap\{[^}]*\}/);
check('fixed rows (incl. #handwrap, #actions and #boardwrap) are flex:none; #selcount is gone from the list',
  fixedRule.includes('flex:none') && !fixedRule.includes('#selcount'), fixedRule);

const handwrapRule = rule(/#handwrap\{margin-top:[^}]*\}/);
check('#handwrap has bottom safe-area clearance',
  handwrapRule.includes('padding-bottom:calc(4px + env(safe-area-inset-bottom))'), handwrapRule);

check('no :has() board floor remains for the two-row hand either',
  !html.includes('#boardwrap{min-height:84px'));
check('hand cards are NOT shrunk (still var(--cardw)/var(--cardh))',
  rule(/\.card\{[^}]*\}/).includes('width:var(--cardw)') && rule(/\.card\{[^}]*\}/).includes('height:var(--cardh)'));
check('big deck/discard cards are NOT shrunk',
  rule(/\.card\.big\{[^}]*\}/).includes('width:var(--bigw)'));

/* ============ Dead discard-pile face ============
   Grey means DEAD, and only dead. The single condition: the pile top is
   not the live discard (the server sends discardLive with every view;
   only the newest discard is ever live — a covered discard is dead
   FOREVER, even when the covering card is taken and it surfaces again,
   and after a knock take the exposed top is already not-live). A discard
   inside the knock window is LIVE — it is being fought over — and shows
   full color, as does a live top on a mustDeck (post-knock) draw. */
{
  const db = html.indexOf('/* DEADCARD-BEGIN');
  const de = html.indexOf('/* DEADCARD-END */');
  if (db < 0 || de < 0) { console.error('FAIL: DEADCARD markers not found'); process.exit(1); }
  const { bbDiscardDead } = new Function(html.slice(db, de) + '\nreturn { bbDiscardDead };')();
  const GT = over => Object.assign({ phase: 'turn', turn: 0, stage: 'draw', mustDeck: false, discardTop: { id: 42, rank: 1, suit: 's', joker: false }, discardLive: true }, over);
  check('alive: live discard on top, normal draw -> full color', bbDiscardDead(GT({}), 0) === false);
  check('alive: knock window open with a live top -> full color (it is being fought over)', bbDiscardDead(GT({ phase: 'window' }), 0) === false);
  check('alive: window open on my act stage with a live top -> full color', bbDiscardDead(GT({ phase: 'window', stage: 'act' }), 0) === false);
  check('alive: mustDeck draw stage with a live top -> full color', bbDiscardDead(GT({ mustDeck: true }), 0) === false);
  check('alive: mustDeck on another seat\'s turn with a live top -> full color', bbDiscardDead(GT({ mustDeck: true, turn: 2 }), 0) === false);
  check('alive: arrange/flip phases with a live top -> full color', bbDiscardDead(GT({ phase: 'arrange' }), 0) === false && bbDiscardDead(GT({ phase: 'flip' }), 0) === false);
  check('dead: exposed covered discard (discardLive false) -> dead even on a normal draw', bbDiscardDead(GT({ discardLive: false }), 0) === true);
  check('dead: not-live top stays dead at the act stage too', bbDiscardDead(GT({ discardLive: false, stage: 'act' }), 0) === true);
  check('dead: not-live top stays dead on another seat\'s turn', bbDiscardDead(GT({ discardLive: false, turn: 2 }), 0) === true);
  check('dead: not-live top stays dead inside the knock window (the window card is a different, live card)', bbDiscardDead(GT({ discardLive: false, phase: 'window' }), 0) === true);
  check('alive: empty pile (no discardTop) with discardLive false -> nothing to grey', bbDiscardDead(GT({ discardTop: null, discardLive: false }), 0) === false);
  check('dead predicate tolerates a null game', bbDiscardDead(null, 0) === false);
  check('client: Take discard button requires a live discard', html.includes("g.discardTop && g.discardLive && !g.mustDeck"));

  const deadRule = rule(/\.card\.deadcard\{[^}]*\}/);
  check('.deadcard style greys + dims the card', deadRule.includes('grayscale(.9)') && deadRule.includes('brightness(.75)') && deadRule.includes('opacity'), deadRule);
  const slotLine = (html.split('\n').find(l => l.includes('discardslot') && l.includes('deadcard')) || '');
  check('render wires .deadcard onto the discardslot card via bbDiscardDead',
    slotLine.includes("classList.add('deadcard')") && slotLine.includes('bbDiscardDead(g, view.you)'), slotLine.trim());
  check('scope: "deadcard" appears ONLY in the CSS rule + the discardslot wiring (readout/deck/hand untouched)',
    (html.match(/deadcard/g) || []).length === 2, 'occurrences=' + (html.match(/deadcard/g) || []).length);
}

check('client marker bumped', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
