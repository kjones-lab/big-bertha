#!/usr/bin/env node
/* Automated checks for the hand-clipping fix: the player's hand was pushed
   off the bottom of the screen because #boardwrap had a 170px min-height
   floor inside a fixed-height flex column — when the fixed rows plus that
   floor exceeded the viewport, the LAST item (the hand) overflowed.
   The fix makes the board the shock absorber (flex:1 + min-height:0 +
   internal scrolling), pins every fixed row to flex:none, and gives the
   hand bottom safe-area clearance. Geometric proof lives in
   scripts/geometry-handfit.js (Playwright); this suite pins the CSS rules.
   Run: node scripts/test-handfit.js  (exit 1 on any failure) */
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
check('#boardwrap is flex:1 with min-height:0 (yields space, no floor)',
  boardRule.includes('flex:1') && boardRule.includes('min-height:0'), boardRule);
check('#boardwrap keeps internal scrolling (overflow-y:auto)',
  boardRule.includes('overflow-y:auto'));
check('#boardwrap no longer has the 170px floor', !boardRule.includes('min-height:170px'));

const fixedRule = rule(/#topbar,#contractLabel,#seats,#coach,#windowbar,#midrow,#actions,#selcount,#handwrap\{[^}]*\}/);
check('fixed rows (incl. #handwrap and #actions) are flex:none',
  fixedRule.includes('flex:none'), fixedRule);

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
   The midrow discard pile renders greyed/dimmed whenever the viewing
   player cannot take it as a draw at that moment: the knock window is
   open (contested card), the pile top is not the live discard (only the
   newest discard is ever live — a covered discard is dead FOREVER, even
   when the covering card is taken and it surfaces again), or it is the
   viewer's draw stage under mustDeck (post-knock forced deck draw).
   All other states stay full color. */
{
  const db = html.indexOf('/* DEADCARD-BEGIN');
  const de = html.indexOf('/* DEADCARD-END */');
  if (db < 0 || de < 0) { console.error('FAIL: DEADCARD markers not found'); process.exit(1); }
  const { bbDiscardDead } = new Function(html.slice(db, de) + '\nreturn { bbDiscardDead };')();
  const G = over => Object.assign({ phase: 'turn', turn: 0, stage: 'draw', mustDeck: false }, over);
  check('dead: knock window open -> pile face is dead', bbDiscardDead(G({ phase: 'window' }), 0) === true);
  check('dead: window open even on my stage -> still dead', bbDiscardDead(G({ phase: 'window', stage: 'act' }), 0) === true);
  check('dead: my draw stage + mustDeck -> pile face is dead', bbDiscardDead({ phase: 'turn', turn: 0, stage: 'draw', mustDeck: true }, 0) === true);
  check('alive: my normal draw stage (pile takeable) -> full color', bbDiscardDead({ phase: 'turn', turn: 0, stage: 'draw', mustDeck: false }, 0) === false);
  check('alive: mustDeck but NOT my turn -> not my barred draw', bbDiscardDead({ phase: 'turn', turn: 2, stage: 'draw', mustDeck: true }, 0) === false);
  check('alive: mustDeck but I am past the draw (act stage) -> full color', bbDiscardDead({ phase: 'turn', turn: 0, stage: 'act', mustDeck: true }, 0) === false);
  check('alive: arrange/flip phases -> full color', bbDiscardDead(G({ phase: 'arrange' }), 0) === false && bbDiscardDead(G({ phase: 'flip' }), 0) === false);
  check('dead predicate tolerates a null game', bbDiscardDead(null, 0) === false);

  /* the covered-discard case: the server sends discardLive with every
     view; a pile top that is not the live discard is dead forever */
  const GT = over => Object.assign({ phase: 'turn', turn: 0, stage: 'draw', mustDeck: false, discardTop: { id: 42, rank: 1, suit: 's', joker: false }, discardLive: true }, over);
  check('alive: live discard on top, normal draw -> full color', bbDiscardDead(GT({}), 0) === false);
  check('dead: exposed covered discard (discardLive false) -> dead even on a normal draw', bbDiscardDead(GT({ discardLive: false }), 0) === true);
  check('dead: exposed covered discard stays dead at the act stage too', bbDiscardDead(GT({ discardLive: false, stage: 'act' }), 0) === true);
  check('dead: exposed covered discard stays dead on another seat\'s turn', bbDiscardDead(GT({ discardLive: false, turn: 2 }), 0) === true);
  check('dead: live top but mustDeck on my draw -> still dead', bbDiscardDead(GT({ mustDeck: true }), 0) === true);
  check('alive: empty pile (no discardTop) with discardLive false -> nothing to grey', bbDiscardDead(GT({ discardTop: null, discardLive: false }), 0) === false);
  check('client: Take discard button requires a live discard', html.includes("g.discardTop && g.discardLive && !g.mustDeck"));

  const deadRule = rule(/\.card\.deadcard\{[^}]*\}/);
  check('.deadcard style greys + dims the card', deadRule.includes('grayscale(.9)') && deadRule.includes('brightness(.75)') && deadRule.includes('opacity'), deadRule);
  const slotLine = (html.split('\n').find(l => l.includes('discardslot') && l.includes('deadcard')) || '');
  check('render wires .deadcard onto the discardslot card via bbDiscardDead',
    slotLine.includes("classList.add('deadcard')") && slotLine.includes('bbDiscardDead(g, view.you)'), slotLine.trim());
  check('scope: "deadcard" appears ONLY in the CSS rule + the discardslot wiring (readout/deck/hand untouched)',
    (html.match(/deadcard/g) || []).length === 2, 'occurrences=' + (html.match(/deadcard/g) || []).length);
}

check('client marker bumped', html.includes('bertha-client: select-laydown-v13-viewport'));
check('service-worker cache bumped to bertha-shell-v14', sw.includes("const CACHE = 'bertha-shell-v14';"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
