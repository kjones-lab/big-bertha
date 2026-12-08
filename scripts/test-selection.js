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

/* 2. Empty selection keeps the plain message. */
check('0-card discard refusal is the plain prompt',
  bbDiscardRefusal([]) === 'Select a card to discard first.');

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
    appendChild(ch) { this.children.push(ch); return ch; },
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
check('client marker bumped', html.includes('bertha-client: select-laydown-v3-selvis'));
check('service-worker cache bumped to bertha-shell-v4', sw.includes("const CACHE = 'bertha-shell-v4';"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
