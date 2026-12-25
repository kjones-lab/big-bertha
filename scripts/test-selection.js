#!/usr/bin/env node
/* Automated check for the selection-visibility fix.
   Extracts the REAL selection-message functions and the REAL cardEl
   renderer from public/index.html and exercises them (cardEl runs against
   a minimal DOM shim), plus source assertions for the new selected style.
   Run: node scripts/test-selection.js  (exit 1 on any failure) */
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

/* ---- pull the real shared constants out of the page ---- */
function grab(re, label) {
  const m = html.match(re);
  if (!m) { console.error('FAIL: could not extract ' + label); process.exit(1); }
  return m[0];
}
const constsSrc = [
  grab(/const SUIT_GLYPH = \{[^}]*\};/, 'SUIT_GLYPH'),
  grab(/const RANK_LABEL = \{[^}]*\};/, 'RANK_LABEL'),
  grab(/const rankLabel = [^\n]+/, 'rankLabel'),
].join('\n');

/* ---- SELMSG block: plain-text selection naming ---- */
const mb = html.indexOf('/* SELMSG-BEGIN');
const me = html.indexOf('/* SELMSG-END */');
if (mb < 0 || me < 0) { console.error('FAIL: SELMSG markers not found in index.html'); process.exit(1); }
const selmsg = new Function(constsSrc + '\n' + html.slice(mb, me) +
  '\nreturn { bbCardName, bbDiscardRefusal, bbSelCountLabel };')();
const { bbDiscardRefusal, bbSelCountLabel } = selmsg;

const nineD = { id: 1, rank: 9, suit: 'd' };
const joker = { id: 2, joker: true };
const aceS = { id: 3, rank: 1, suit: 's' };

/* 1. The reported bug: 9♦ + Joker selected, DISCARD tapped. The refusal
      must name BOTH cards so the player can see the invisible extra pick. */
const msg2 = bbDiscardRefusal([nineD, joker]);
check('2-card discard refusal names both cards',
  msg2 === 'You have 2 cards selected: 9♦ and Joker. Discard needs exactly one — tap a selected card to unselect it.',
  msg2);

/* 2. Empty selection gets its own honest message (selection was lost),
      distinct from the too-many-cards case. */
check('0-card discard refusal says the selection was lost',
  bbDiscardRefusal([]) === 'No card is selected — the game lost track of your selection. Tap the card you want to discard, then tap DISCARD.',
  bbDiscardRefusal([]));

/* 3. Three selected cards are all named. */
const msg3 = bbDiscardRefusal([aceS, nineD, joker]);
check('3-card discard refusal names all three cards',
  msg3.includes('3 cards selected') && msg3.includes('A♠') && msg3.includes('9♦') && msg3.includes('Joker'),
  msg3);

/* 4. Selection-count label wording. */
check('count label: 1 card', bbSelCountLabel(1) === '1 card selected');
check('count label: 2 cards', bbSelCountLabel(2) === '2 cards selected');

/* ---- cardEl against a minimal DOM shim ---- */
function makeEl() {
  let classes = new Set();
  const el = {
    children: [],
    dataset: {},
    style: {},
    textContent: '',
    innerHTML: '',
    listeners: {},
    appendChild(ch) { this.children.push(ch); return ch; },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    setPointerCapture() {},
    dispatch(ev, e) { (this.listeners[ev] || []).forEach(f => f(e)); },
  };
  Object.defineProperty(el, 'className', {
    get() { return [...classes].join(' '); },
    set(v) { classes = new Set(String(v).split(/\s+/).filter(Boolean)); },
  });
  el.classList = {
    add: (...cs) => cs.forEach(c => classes.add(c)),
    remove: (...cs) => cs.forEach(c => classes.delete(c)),
    contains: c => classes.has(c),
    toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : !!force; if (on) classes.add(c); else classes.delete(c); return on; },
  };
  return el;
}
const documentShim = { createElement: () => makeEl() };
const cb = html.indexOf('function cardEl(');
const ce = html.indexOf('function cardText');
if (cb < 0 || ce < 0) { console.error('FAIL: cardEl source not found'); process.exit(1); }
const cardEl = new Function('document', constsSrc + '\n' + html.slice(cb, ce) + '\nreturn cardEl;')(documentShim);

function badgeOf(el) { return el.children.find(ch => ch.className.split(/\s+/).includes('selbadge')); }

/* 5. A selected JOKER renders through the new badge/outline class path —
      this is the exact case that was invisible before the fix. */
const selJoker = cardEl(joker, { sel: true });
check('selected joker gets .sel class', selJoker.classList.contains('sel') && selJoker.classList.contains('joker'));
check('selected joker gets a ✓ badge', !!badgeOf(selJoker) && badgeOf(selJoker).textContent === '✓');

/* 6. A selected natural card gets the same treatment. */
const selNine = cardEl(nineD, { sel: true });
check('selected 9♦ gets .sel class + ✓ badge', selNine.classList.contains('sel') && !!badgeOf(selNine));

/* 7. Unselected cards get neither. */
const plainJoker = cardEl(joker, {});
check('unselected joker has no .sel class and no badge', !plainJoker.classList.contains('sel') && !badgeOf(plainJoker));

/* ---- source assertions: the style itself cannot hide again ---- */
const selRule = (html.match(/\.card\.sel\{[^}]*\}/) || [''])[0];
check('.card.sel outline is high-contrast cyan, not gold', selRule.includes('#00e0ff') && !selRule.includes('var(--gold)'), selRule);
check('.selbadge style exists', /\.selbadge\{/.test(html));
check('selcount row is REMOVED from the game screen (testers: it ate board space)',
  !html.includes('id="selcount"') && !html.includes('id="selcountTxt"') && !html.includes('id="btnClearSel"'));
check('renderActions no longer drives a selection-count row', !html.includes('selcount'));
check('the per-card selection visuals stay: cyan outline + ✓ badge classes intact',
  html.includes('.card.sel{') && html.includes('.selbadge{'));
check('old uninformative discard alert is gone', !html.includes('Select exactly one card to discard.'));
check('client marker bumped', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));

/* ---- self-heal + gesture hardening (source assertions) ---- */
const pruneCount = html.split('selected.forEach(id => { if (!ids.has(id)) selected.delete(id); });').length - 1;
check('selection prune exists in BOTH renderHand and the discard self-heal', pruneCount === 2, 'count=' + pruneCount);
const disRegion = html.slice(html.indexOf("const dis = btn('DISCARD'"), html.indexOf("const dis = btn('DISCARD'") + 1200);
check('discard handler re-renders and re-checks before refusing',
  disRegion.includes('renderGame();') && disRegion.includes('bbDiscardRefusal'));
check('discard button disables itself after a successful send', disRegion.includes('dis.disabled = true'));
check('pointercancel resets the gesture state', html.includes("addEventListener('pointercancel'"));

/* ---- gesture simulation: the tap/drag discrimination ----
   Extracts the REAL attachCardGestures and drives it with synthetic
   pointer events against the shim. The reported failure mode: a phone
   tap with slight finger drift was classified as a drag (old 9px
   threshold), so taps never toggled and the selection could never be
   brought back to exactly 1. */
const gb = html.indexOf('let dragInfo = null;');
const ge = html.indexOf('function statusMsg');
if (gb < 0 || ge < 0) { console.error('FAIL: gesture source not found'); process.exit(1); }
const gSelected = new Set();
const gSend = [];
const gHand = [{ id: 1, rank: 9, suit: 'd' }, { id: 2, rank: 5, suit: 's' }, { id: 3, rank: 7, suit: 'c' }];
const gView = { game: { myHand: gHand } };
const gSelOrder = [];
const { attachCardGestures } = new Function('selected', 'selOrder', 'renderGame', 'maybeAskPlays', 'view', 'send',
  html.slice(gb, ge) + '\nreturn { attachCardGestures };')(gSelected, gSelOrder, () => {}, () => {}, gView, o => gSend.push(o));

function tap(el, x0, x1) {
  el.dispatch('pointerdown', { clientX: x0, pointerId: 1 });
  if (x1 !== x0) el.dispatch('pointermove', { clientX: x1, pointerId: 1 });
  el.dispatch('pointerup', { clientX: x1, pointerId: 1 });
}

/* 8. A tap with 12px of finger jitter must SELECT the card. (With the
      old 9px threshold this was a "drag" and nothing was selected.) */
let el9 = makeEl(); attachCardGestures(el9, gHand[0]);
tap(el9, 100, 112);
check('jitter tap (12px) selects exactly one card — discard gate passes',
  gSelected.size === 1 && gSelected.has(1) && gSend.length === 0,
  'size=' + gSelected.size);

/* 9. A second jitter tap on the same card DESELECTS it — the set can
      always be brought back down. */
el9 = makeEl(); attachCardGestures(el9, gHand[0]);
tap(el9, 200, 189);
check('second jitter tap deselects the card', gSelected.size === 0, 'size=' + gSelected.size);

/* 10. A decisive drag still rearranges and does NOT toggle. */
const elDrag = makeEl(); attachCardGestures(elDrag, gHand[0]);
tap(elDrag, 100, 165);
check('decisive drag (65px) reorders via sort, selection untouched',
  gSelected.size === 0 && gSend.length === 1 && gSend[0].a === 'sort',
  JSON.stringify(gSend));

/* 11. The ✕ Clear escape hatch is GONE with the selcount row (Item 5):
       unselecting is done by tapping the selected cards again — gesture
       checks 8/9 above prove the set can always be brought back down. */
check('no Clear control remains anywhere', !html.includes('btnClearSel') && !html.includes('Clear</button>'));

/* ---- SUITSEQ: Sort-by-Suit alternates colors (H, C, D, S base) ----
   Extracts the REAL bbSuitSequence/bbSuitOrderFor from the page and
   drives them, then replays sortHand's suit comparator over full hands. */
const sb = html.indexOf('/* SUITSEQ-BEGIN');
const se = html.indexOf('/* SUITSEQ-END */');
if (sb < 0 || se < 0) { console.error('FAIL: SUITSEQ markers not found in index.html'); process.exit(1); }
const { bbSuitSequence, bbSuitOrderFor } = new Function(
  html.slice(sb, se) + '\nreturn { bbSuitSequence, bbSuitOrderFor };')();
const seqEq = (suits, want) => JSON.stringify(bbSuitSequence(suits)) === JSON.stringify(want);

check('suit sequence: all four suits = H,C,D,S', seqEq(['s', 'h', 'd', 'c'], ['h', 'c', 'd', 's']), bbSuitSequence(['s', 'h', 'd', 'c']).join(','));
check('suit sequence: H/D/S hand = H,S,D (black splits the reds)', seqEq(['h', 'd', 's'], ['h', 's', 'd']), bbSuitSequence(['h', 'd', 's']).join(','));
check('suit sequence: H/D only = H,D (alternation impossible, base order)', seqEq(['d', 'h'], ['h', 'd']));
check('suit sequence: C/S only = C,S (both black, base order)', seqEq(['s', 'c'], ['c', 's']));
check('suit sequence: D/S = D,S and C/D = C,D', seqEq(['s', 'd'], ['d', 's']) && seqEq(['d', 'c'], ['c', 'd']));
check('suit sequence: single suit passes through', seqEq(['d'], ['d']) && seqEq([], []));

/* Full-hand replay of the sortHand 'suit' comparator: jokers last, then
   the alternating suit order, ranks ascending (ACE HIGH, via the real
   bbSortRankKey extracted from the page) inside each suit. */
const kb = html.indexOf('/* SORTKEY-BEGIN');
const ke = html.indexOf('/* SORTKEY-END */');
if (kb < 0 || ke < 0) { console.error('FAIL: SORTKEY markers not found in index.html'); process.exit(1); }
const { bbSortRankKey } = new Function(
  html.slice(kb, ke) + '\nreturn { bbSortRankKey };')();
function suitSort(hand) {
  const order = bbSuitOrderFor(hand);
  return hand.slice().sort((a, b) => {
    if (a.joker || b.joker) return a.joker ? 1 : -1;
    return order[a.suit] - order[b.suit] || bbSortRankKey(a) - bbSortRankKey(b);
  });
}
const C = (rank, suit) => ({ rank, suit, joker: false });
const JK = () => ({ rank: 0, suit: 'j', joker: true });
const sortedSuits = h => suitSort(h).map(c => c.joker ? 'J' : c.suit + c.rank).join(' ');
const handAll = [C(9, 's'), C(3, 'd'), JK(), C(12, 'h'), C(2, 'c'), C(5, 'h'), C(7, 's'), C(4, 'd'), C(11, 'c'), C(1, 'd')];
check('full hand sorts H,C,D,S with ranks ascending (Ace HIGH: d1 after d4) and joker last',
  sortedSuits(handAll) === 'h5 h12 c2 c11 d3 d4 d1 s7 s9 J', sortedSuits(handAll));
const handHDS = [C(8, 'd'), C(2, 's'), C(6, 'h'), C(4, 'd'), C(10, 's'), JK()];
check('H/D/S hand sorts H,S,D (no red-red adjacency)',
  sortedSuits(handHDS) === 'h6 s2 s10 d4 d8 J', sortedSuits(handHDS));
const handCS = [C(9, 's'), C(3, 'c'), C(13, 's'), C(5, 'c')];
check('C/S-only hand sorts C then S, ranks ascending',
  sortedSuits(handCS) === 'c3 c5 s9 s13', sortedSuits(handCS));

/* Source assertions: sortHand routes 'suit' through the alternation and
   keys BOTH comparators by bbSortRankKey (Ace HIGH); the 'rank'
   comparator's fixed-table suit tiebreak is unchanged. */
const shRegion = html.slice(html.indexOf('function sortHand'), html.indexOf('function sortHand') + 700);
check("sortHand uses bbSuitOrderFor for Sort: Suit", shRegion.includes("by === 'suit' ? bbSuitOrderFor(hand)"));
check("sortHand keys Aces HIGH for Sort: Rank (fixed-table suit tiebreak kept)", shRegion.includes("if (by === 'rank') return bbSortRankKey(a) - bbSortRankKey(b) || suitOrder[a.suit] - suitOrder[b.suit];"));
check("sortHand keys Aces HIGH within suits for Sort: Suit", shRegion.includes("return altSuitOrder[a.suit] - altSuitOrder[b.suit] || bbSortRankKey(a) - bbSortRankKey(b);"));

/* ---- fan board (source assertions; geometry is verified live) ---- */
check('board cards are compact (40x56 vs 54x76 hand cards)',
  html.includes('#boardwrap .card{width:40px; height:56px;'));
check('board lays owner groups out as full-width stacked rows (the 2-column grid is gone)',
  html.includes('#board{display:block;}') && !html.includes('#board{display:grid;'));
check('board piles are horizontal fans (16px pitch default: -(40-16) margin; sets fan identically)',
  html.includes('#boardwrap .pile .card{margin-left:-24px;}') && !html.includes('.pile.set .card{'));
check('renderBoard tags piles with their type',
  html.includes("pile.className = 'pile ' + p.type;"));
check('hand/deck/discard card sizes untouched',
  html.includes('--cardw:54px; --cardh:76px; --bigw:76px; --bigh:106px;'));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
