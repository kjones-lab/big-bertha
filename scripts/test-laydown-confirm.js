#!/usr/bin/env node
/* Automated checks for the laydown-confirmation fix:
   1. The arrangement modal must make confirmation UNMISTAKABLE. With
      exactly one arrangement there is a big gold LAY IT DOWN button under
      the preview (the tappable preview box alone read as a dead end); with
      several arrangements each option carries a TAP TO LAY DOWN pill.
      Exercises the REAL onLayDownTap + bbArrangements + cardEl extracted
      from public/index.html against a minimal DOM shim.
   2. The mini joker must render cleanly: JOKER on one line at a size that
      fits the 34px mini card, and the vertical side word (which overflowed
      the 48px mini card and collided with the "= 8" caption) hidden at
      mini size. Full-size hand jokers are untouched.
   Run: node scripts/test-laydown-confirm.js  (exit 1 on any failure) */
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
function grab(re, label) {
  const m = html.match(re);
  if (!m) { console.error('FAIL: could not extract ' + label); process.exit(1); }
  return m[0];
}

/* ---- shared constants ---- */
const constsSrc = [
  grab(/const SUIT_GLYPH = \{[^}]*\};/, 'SUIT_GLYPH'),
  grab(/const RANK_LABEL = \{[^}]*\};/, 'RANK_LABEL'),
  grab(/const rankLabel = [^\n]+/, 'rankLabel'),
  grab(/const CONTRACT_TYPES = [^\n]+/, 'CONTRACT_TYPES'),
  grab(/function esc\(s\) \{[^}]*\}/, 'esc'),
].join('\n');

/* ---- minimal DOM shim (same style as test-selection.js) ---- */
function makeEl() {
  let classes = new Set();
  const el = {
    children: [],
    dataset: {},
    style: {},
    textContent: '',
    innerHTML: '',
    onclick: null,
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
function walk(el, out = []) {
  out.push(el);
  (el.children || []).forEach(ch => walk(ch, out));
  return out;
}
function byClass(el, cls) { return walk(el).filter(e => e.className && e.className.split(/\s+/).includes(cls)); }

/* ---- real cardEl ---- */
const cb = html.indexOf('function cardEl(');
const ce = html.indexOf('function cardText');
if (cb < 0 || ce < 0) { console.error('FAIL: cardEl source not found'); process.exit(1); }
const cardEl = new Function('document', constsSrc + '\n' + html.slice(cb, ce) + '\nreturn cardEl;')(documentShim);

/* ---- real bbArrangements ---- */
const ab = html.indexOf('/* ARRANGEMENTS-BEGIN');
const ae = html.indexOf('/* ARRANGEMENTS-END */');
if (ab < 0 || ae < 0) { console.error('FAIL: ARRANGEMENTS markers not found'); process.exit(1); }
const { bbArrangements } = new Function(html.slice(ab, ae) + '\nreturn { bbArrangements };')();

/* ---- real onLayDownTap, with injected page globals ---- */
const ob = html.indexOf('function onLayDownTap()');
const oe = html.indexOf("$('btnCloseArrange')");
if (ob < 0 || oe < 0) { console.error('FAIL: onLayDownTap source not found'); process.exit(1); }
const onLayDownTapSrc = html.slice(ob, oe);

function runModal(hand, selectedIds, round) {
  const registry = { arrangeTitle: makeEl(), arrangeBody: makeEl(), ovlArrange: makeEl() };
  const $ = id => registry[id];
  const view = { game: { myHand: hand, contract: '2 sets of 3', round } };
  const selected = new Set(selectedIds);
  const sent = [];
  const send = m => sent.push(m);
  const factory = new Function('document', '$', 'view', 'selected', 'send', 'bbArrangements', 'cardEl',
    constsSrc + '\n' + onLayDownTapSrc + '\nreturn onLayDownTap;');
  const onLayDownTap = factory(documentShim, $, view, selected, send, bbArrangements, cardEl);
  onLayDownTap();
  return { registry, selected, sent };
}
const C = (id, rank, suit) => ({ id, rank, suit });
const J = id => ({ id, joker: true });
function payloadMatchesOption(payload, opt) {
  if (!payload || payload.t !== 'act' || payload.a !== 'laydown') return false;
  const got = payload.groups.map(g => g.cardIds.slice().sort((x, y) => x - y).join(',')).sort();
  const want = opt.groups.map(g => g.cardIds.slice().sort((x, y) => x - y).join(',')).sort();
  return JSON.stringify(got) === JSON.stringify(want);
}

/* ============ 1a. SINGLE arrangement (Kyle's screenshot: 8♠ 8♦ J + Q♠ Q♦ Q♥) ============ */
{
  const hand = [C(1, 8, 's'), C(2, 8, 'd'), J(3), C(4, 12, 's'), C(5, 12, 'd'), C(6, 12, 'h'), C(7, 1, 's')];
  const options = bbArrangements(hand.slice(0, 6), ['set', 'set']);
  check('fixture: screenshot hand has exactly 1 arrangement', options.length === 1, 'got ' + options.length);

  const { registry, selected, sent } = runModal(hand, [1, 2, 3, 4, 5, 6], 1);
  const body = registry.arrangeBody;
  const intro = body.children.find(e => e.textContent.includes('lay down'));
  check('single: intro copy points at the button', !!intro && intro.textContent.includes('Tap LAY IT DOWN to play them'), intro && intro.textContent);
  const wraps = byClass(body, 'arrangeopt');
  check('single: exactly one preview box', wraps.length === 1);
  check('single: preview box carries NO tap pill (the button does the talking)', byClass(body, 'arrangetap').length === 0);
  const goBtn = body.children.find(e => e.textContent === 'LAY IT DOWN');
  check('single: a LAY IT DOWN button sits under the preview',
    !!goBtn && goBtn.className.includes('btn') && goBtn.className.includes('gold') && goBtn.className.includes('big'),
    goBtn && goBtn.className);
  check('single: modal is shown', registry.ovlArrange.classList.contains('on'));
  goBtn.onclick();
  check('single: button sends exactly one laydown action', sent.length === 1 && payloadMatchesOption(sent[0], options[0]),
    JSON.stringify(sent[0] && sent[0].groups));
  check('single: send carries the chosen joker assignment',
    sent.length === 1 && sent[0].groups.some(g => g.assign && g.assign.some(a => a.id === 3 && a.as === 8)));
  check('single: selection cleared + modal closed after send',
    selected.size === 0 && !registry.ovlArrange.classList.contains('on'));
}
{
  // the preview box itself must stay tappable too (same action)
  const hand = [C(1, 8, 's'), C(2, 8, 'd'), J(3), C(4, 12, 's'), C(5, 12, 'd'), C(6, 12, 'h')];
  const options = bbArrangements(hand, ['set', 'set']);
  const { registry, selected, sent } = runModal(hand, [1, 2, 3, 4, 5, 6], 1);
  const wrap = byClass(registry.arrangeBody, 'arrangeopt')[0];
  wrap.onclick();
  check('single: tapping the preview box still sends the same laydown',
    sent.length === 1 && payloadMatchesOption(sent[0], options[0]) && selected.size === 0);
}

/* ============ 1b. MULTIPLE arrangements: every option labelled tappable ============ */
{
  const hand = [C(11, 2, 's'), C(12, 2, 'h'), C(13, 2, 'd'), C(14, 2, 'c'), J(15), J(16), C(17, 9, 's')];
  const options = bbArrangements(hand.slice(0, 6), ['set', 'set']);
  check('fixture: four 2s + 2 jokers has exactly 2 arrangements', options.length === 2, 'got ' + options.length);

  const { registry, selected, sent } = runModal(hand, [11, 12, 13, 14, 15, 16], 1);
  const body = registry.arrangeBody;
  const wraps = byClass(body, 'arrangeopt');
  check('multi: two preview boxes', wraps.length === 2);
  check('multi: EVERY option carries a TAP TO LAY DOWN pill',
    wraps.every(w => byClass(w, 'arrangetap').some(e => e.textContent === 'TAP TO LAY DOWN')));
  check('multi: no single LAY IT DOWN button (choice comes first)',
    !body.children.some(e => e.textContent === 'LAY IT DOWN'));
  wraps[1].onclick();
  check('multi: tapping the second box sends ITS arrangement',
    sent.length === 1 && payloadMatchesOption(sent[0], options[1]) && selected.size === 0);
}

/* ============ 1c. Untouched states: no-cards and invalid stay Close-only ============ */
{
  const hand = [C(21, 5, 's'), C(22, 9, 'h')];
  const none = runModal(hand, [], 1);
  check('no-cards state: prompt only, no confirm button, no pill',
    !none.registry.arrangeBody.children.some(e => e.textContent === 'LAY IT DOWN') && byClass(none.registry.arrangeBody, 'arrangetap').length === 0 && none.sent.length === 0);
  const bad = runModal(hand, [21, 22], 1);
  check('invalid state: refusal only, no confirm button, selection kept',
    !bad.registry.arrangeBody.children.some(e => e.textContent === 'LAY IT DOWN') && bad.selected.size === 2 && bad.sent.length === 0);
}

/* ============ 2. Mini joker rendering ============ */
{
  const mj = cardEl({ id: 99, joker: true }, { mini: true });
  check('mini joker element has .mini + .joker classes', mj.classList.contains('mini') && mj.classList.contains('joker'));
  check('mini joker markup uses the .jword element (no inline 12px style)',
    mj.innerHTML.includes('class="jword"') && !mj.innerHTML.includes('font-size:12px'), mj.innerHTML);
  const full = cardEl({ id: 98, joker: true }, {});
  check('full-size joker uses the same .jword markup (design unchanged, CSS-sized)',
    full.innerHTML.includes('class="jword"') && !full.classList.contains('mini'));
  const jwordRule = (html.match(/\.card\.joker \.jk \.jword\{[^}]*\}/) || [''])[0];
  check('full-size .jword keeps the original 12px size', jwordRule.includes('font-size:12px') && jwordRule.includes('white-space:nowrap'), jwordRule);
  const miniWord = (html.match(/\.mini\.joker \.jk \.word\{[^}]*\}/) || [''])[0];
  check('mini joker hides the vertical side word (the caption collider)', miniWord.includes('display:none'), miniWord);
  const miniJword = (html.match(/\.mini\.joker \.jk \.jword\{[^}]*\}/) || [''])[0];
  check('mini .jword is sized to fit one line on a 34px card (<=8px)', /font-size:[0-8]px/.test(miniJword), miniJword);
  const miniFace = (html.match(/\.mini\.joker \.jk \.face\{[^}]*\}/) || [''])[0];
  check('mini jester face is scaled down', /font-size:1[0-9]px/.test(miniFace), miniFace);
  check('.jokercap caption style still exists for the assignment label', /\.jokercap\{[^}]*white-space:nowrap/.test(html));
  check('.arrangetap pill style exists', /\.arrangetap\{[^}]*var\(--gold\)/.test(html));
}

/* ============ Version pins for this cycle ============ */
check('client marker bumped', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
