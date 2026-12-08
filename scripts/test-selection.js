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
check('selcount label element exists in the game screen', html.includes('id="selcount"'));
check('selcount is driven from renderActions', html.includes("bbSelCountLabel(selected.size)"));
check('old uninformative discard alert is gone', !html.includes('Select exactly one card to discard.'));
check('client marker bumped', html.includes('bertha-client: select-laydown-v6-resilience'));
check('service-worker cache bumped to bertha-shell-v7', sw.includes("const CACHE = 'bertha-shell-v7';"));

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
const { attachCardGestures } = new Function('selected', 'renderGame', 'maybeAskPlays', 'view', 'send',
  html.slice(gb, ge) + '\nreturn { attachCardGestures };')(gSelected, () => {}, () => {}, gView, o => gSend.push(o));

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

/* 11. The ✕ Clear escape hatch: present in the selcount row, wired to
       empty the selection in one tap. */
check('Clear control lives in the selection-count row',
  html.indexOf('id="selcount"') > -1 &&
  html.indexOf('id="selcount"') < html.indexOf('id="btnClearSel"') &&
  html.indexOf('id="btnClearSel"') < html.indexOf('id="handwrap"'));
check('Clear control empties the selection and re-renders',
  html.includes("$('btnClearSel').onclick = () => { selected.clear(); renderGame(); };"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
