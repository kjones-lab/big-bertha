#!/usr/bin/env node
/* Automated check for the two-row hand (>12 cards).
   Extracts the REAL renderHand + attachCardGestures + cardEl from
   public/index.html and drives them against a minimal DOM shim:
   row split/order at 12/13/15 cards, selection toggles in both rows,
   and drag-reorder across rows producing the expected flattened order
   in the 'sort' action sent to the server.
   Run: node scripts/test-handrows.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* ---- shared constants + cardEl (same extraction as test-selection) ---- */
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

/* ---- DOM shim (innerHTML='' clears children, like a real element) ---- */
function makeEl() {
  let classes = new Set();
  let htmlStr = '';
  const el = {
    children: [],
    dataset: {},
    style: {},
    textContent: '',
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
  Object.defineProperty(el, 'innerHTML', {
    get() { return htmlStr; },
    set(v) { htmlStr = String(v); if (v === '') el.children = []; },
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

/* ---- renderHand + attachCardGestures, with injected deps ---- */
const hb = html.indexOf('function renderHand');
const he = html.indexOf('function statusMsg');
if (hb < 0 || he < 0) { console.error('FAIL: hand source not found'); process.exit(1); }
const handRoot = makeEl();
const selected = new Set();
const sent = [];
const view = { game: { myHand: [] } };
const holder = { render: () => {} };
const mod = new Function('document', '$', 'cardEl', 'selected', 'selOrder', 'view', 'send', 'renderGame', 'maybeAskPlays',
  html.slice(hb, he) + '\nreturn { renderHand, attachCardGestures };')(
  documentShim, () => handRoot, cardEl, selected, [], view, o => sent.push(o), () => holder.render(), () => {});
holder.render = () => mod.renderHand(view.game);

const mkHand = n => Array.from({ length: n }, (_, i) => ({ id: i + 1, rank: (i % 13) + 1, suit: 'shdc'[i % 4], joker: false }));
function render(n) {
  view.game.myHand = mkHand(n);
  selected.clear(); sent.length = 0;
  mod.renderHand(view.game);
}
const flatIds = () => {
  const out = [];
  handRoot.children.forEach(ch => {
    if (ch.classList.contains('handrow')) ch.children.forEach(c => out.push(+c.dataset.cid));
    else out.push(+ch.dataset.cid);
  });
  return out;
};
const rowsOf = () => handRoot.children.filter(ch => ch.classList.contains('handrow'));
const elFor = id => {
  let found = null;
  handRoot.children.forEach(ch => {
    if (ch.classList.contains('handrow')) ch.children.forEach(c => { if (+c.dataset.cid === id) found = c; });
    else if (+ch.dataset.cid === id) found = ch;
  });
  return found;
};
function gesture(el, x0, y0, x1, y1) {
  el.dispatch('pointerdown', { clientX: x0, clientY: y0, pointerId: 1 });
  el.dispatch('pointermove', { clientX: x1, clientY: y1, pointerId: 1 });
  el.dispatch('pointerup', { clientX: x1, clientY: y1, pointerId: 1 });
}

/* 1. 12 cards: single row, no .handrow wrappers, order intact. */
render(12);
check('12 cards render as ONE row (no handrow wrappers, no .tworow)',
  !handRoot.classList.contains('tworow') && rowsOf().length === 0 && handRoot.children.length === 12);
check('12-card flattened order is 1..12', JSON.stringify(flatIds()) === JSON.stringify(mkHand(12).map(c => c.id)));

/* 2. 13 cards: two rows, 7 top / 6 bottom, reading order preserved. */
render(13);
check('13 cards switch the hand to .tworow with 2 rows',
  handRoot.classList.contains('tworow') && rowsOf().length === 2);
check('13-card split is 7 top / 6 bottom', rowsOf()[0].children.length === 7 && rowsOf()[1].children.length === 6,
  rowsOf().map(r => r.children.length).join('/'));
check('13-card flattened order is 1..13', JSON.stringify(flatIds()) === JSON.stringify(mkHand(13).map(c => c.id)));

/* 3. 15 cards: 8 top / 7 bottom, reading order preserved. */
render(15);
check('15-card split is 8 top / 7 bottom', rowsOf()[0].children.length === 8 && rowsOf()[1].children.length === 7,
  rowsOf().map(r => r.children.length).join('/'));
check('15-card flattened order is 1..15', JSON.stringify(flatIds()) === JSON.stringify(mkHand(15).map(c => c.id)));

/* 4. Selection toggles in BOTH rows and re-renders with badge + outline. */
render(15);
gesture(elFor(12), 100, 200, 103, 202); // bottom-row card, tap with jitter
check('tap selects a bottom-row card', selected.has(12) && selected.size === 1, 'size=' + selected.size);
gesture(elFor(3), 100, 100, 98, 101); // top-row card
check('tap selects a top-row card too', selected.has(3) && selected.size === 2, 'size=' + selected.size);
mod.renderHand(view.game);
const badgeOf = el => el.children.find(ch => ch.className.split(/\s+/).includes('selbadge'));
check('selected cards in both rows re-render with .sel + ✓ badge',
  elFor(12).classList.contains('sel') && !!badgeOf(elFor(12)) && elFor(3).classList.contains('sel') && !!badgeOf(elFor(3)));
gesture(elFor(12), 100, 200, 101, 200);
check('second tap deselects the bottom-row card', !selected.has(12) && selected.has(3));

/* 5. Drag DOWN across rows: card id 2 (index 1, top row) dropped one row
      lower at the same column must land at flattened index 8+1 = 9, and
      the 'sort' action must carry exactly that flattened order. */
render(15);
gesture(elFor(2), 100, 100, 100, 188);
const wantDown = [1, 3, 4, 5, 6, 7, 8, 9, 10, 2, 11, 12, 13, 14, 15];
check('drag down a row sends one sort action', sent.length === 1 && sent[0].a === 'sort', JSON.stringify(sent));
check('drag down a row: sort order has id 2 at index 9',
  JSON.stringify(sent[0] && sent[0].order) === JSON.stringify(wantDown), JSON.stringify(sent[0] && sent[0].order));
check('drag down a row: local hand matches the sent order',
  JSON.stringify(view.game.myHand.map(c => c.id)) === JSON.stringify(wantDown));

/* 6. Drag UP across rows: card id 11 (index 10, bottom row, column 2)
      dropped one row up lands at flattened index 2. */
render(15);
gesture(elFor(11), 100, 188, 100, 100);
const wantUp = [1, 2, 11, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15];
check('drag up a row: sort order has id 11 at index 2',
  sent.length === 1 && JSON.stringify(sent[0].order) === JSON.stringify(wantUp), JSON.stringify(sent[0] && sent[0].order));

/* 7. Horizontal drag still works in two-row mode (same-row move). */
render(15);
gesture(elFor(1), 100, 100, 165, 102);
const wantHoriz = [2, 3, 1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
check('horizontal drag in two-row mode moves +2 within the flattened order',
  sent.length === 1 && JSON.stringify(sent[0].order) === JSON.stringify(wantHoriz), JSON.stringify(sent[0] && sent[0].order));

/* 8. A vertical drag in a SINGLE-row hand stays a tap (no behavior change
      for <=12 cards: dy is ignored outside two-row mode). */
render(11);
gesture(elFor(4), 100, 100, 102, 190);
check('single-row hand: vertical drift still counts as a tap (selects)',
  selected.has(4) && sent.length === 0, 'selected=' + [...selected].join(',') + ' sent=' + sent.length);

/* ---- source assertions ---- */
check('renderHand splits only past 12 cards', html.includes('g.myHand.length > 12') && html.includes('Math.ceil(g.myHand.length / 2)'));
check('two-row CSS exists (column hand + handrow strips)',
  html.includes('#hand.tworow{flex-direction:column;') && html.includes('.handrow{display:flex;'));
check('drag records two-row mode at pointerdown', html.includes('twoRows: !!(view.game && view.game.myHand.length > 12)'));
check('drag row pitch is 84px (76px card + 8px row gap)', html.includes('/ 84)'));
check('board has NO min-height floor even with a two-row hand (hand always wins the space)',
  !html.includes('#boardwrap{min-height:84px') && !html.includes('min-height:170px'));
check('hand cards keep full size (54x76 vars unchanged)', html.includes('--cardw:54px; --cardh:76px;'));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
