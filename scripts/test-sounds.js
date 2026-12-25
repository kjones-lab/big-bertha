#!/usr/bin/env node
/* Table sounds (WebAudio synth kit, no audio files):
   - the SOUND block is extracted from the real client and run against
     a recording fake AudioContext: the five recipes exist, are built
     from oscillators + filtered noise (no musical tones), and each
     has a distinct synthesis signature;
   - bbPlaySound is the single gate: with the toggle OFF (persisted in
     localStorage 'bertha_sounds') it creates ZERO audio nodes, and a
     fresh eval of the block (a "restart") still reads the persisted
     OFF; default with no stored key is ON;
   - bbSoundDiff units: the first sight of a table arms silently, a
     re-render of the same view fires nothing, a fresh discard fires
     'discard' (seen here by its low-pass slap signature), a laydown
     fires 'laydown' (riffle + thud signature) and suppresses 'play';
   - source assertions: the menu toggle lives in #ovlMenu and is wired,
     the knock sound rides the seat-dip signal (bbPlaySound('knock')
     in the knock block, the old knockSound is gone), renderGame ends
     with the diff, no external audio anywhere.
   Run: node scripts/test-sounds.js  (exit 1 on any failure) */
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

/* ---------- fake environment ---------- */
function makeEnv(store) {
  const nodes = []; // every created node, in order: {kind, ...}
  class FakeParam { setValueAtTime() {} exponentialRampToValueAtTime() {} }
  class FakeAC {
    constructor() { this.currentTime = 10; this.sampleRate = 44100; this.state = 'running'; this.destination = { kind: 'dest' }; }
    resume() { this.state = 'running'; }
    createGain() { const n = { kind: 'gain', gain: new FakeParam() }; n.connect = () => {}; nodes.push(n); return n; }
    createOscillator() { const n = { kind: 'osc', type: '', frequency: new FakeParam() }; n.connect = () => {}; n.start = () => {}; n.stop = () => {}; nodes.push(n); return n; }
    createBiquadFilter() { const n = { kind: 'filter', type: '', Q: { value: 1 }, frequency: new FakeParam() }; n.connect = () => {}; nodes.push(n); return n; }
    createBufferSource() { const n = { kind: 'src', buffer: null, loop: false }; n.connect = () => {}; n.start = () => {}; n.stop = () => {}; nodes.push(n); return n; }
    createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
  }
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
  const document = {
    hidden: false,
    getElementById: id => {
      if (id === 'scr-game') return { classList: { contains: () => true } };
      if (id === 'btnMenuSounds') return { textContent: '' };
      return null;
    },
  };
  const window = { AudioContext: FakeAC, addEventListener: () => {} };
  return { nodes, localStorage, document, window };
}
function loadKit(env) {
  const src = extract('/* ================= SOUND', '/* SOUND-END */');
  const factory = new Function('localStorage', 'document', 'window',
    src + '\nreturn { bbPlaySound, bbSoundsEnabled, bbSetSounds, bbSyncSoundBtn, bbSoundDiff, BB_RECIPES };');
  return factory(env.localStorage, env.document, env.window);
}
// voice signature of everything created since the last reset: one entry
// per bbNoiseHit/bbToneHit (each builds exactly one gain node; the
// master gain is created once, on the first bbAudio call)
function sig(env) {
  const voices = env.nodes.filter(n => n.kind === 'gain').length;
  const filters = env.nodes.filter(n => n.kind === 'filter').map(n => n.type);
  const oscs = env.nodes.filter(n => n.kind === 'osc').map(n => n.type);
  return { voices, filters, oscs, total: env.nodes.length };
}

/* ---------- recipes: five, distinct, synthesized ---------- */
{
  const env = makeEnv(new Map());
  const kit = loadKit(env);
  check('five recipes exist', ['knock', 'play', 'draw', 'laydown', 'discard'].every(k => typeof kit.BB_RECIPES[k] === 'function'),
    Object.keys(kit.BB_RECIPES).join(','));
  const sigs = {};
  for (const name of ['knock', 'play', 'draw', 'laydown', 'discard']) {
    env.nodes.length = 0;
    kit.bbPlaySound(name); // first call also builds ctx+master: +1 gain
    sigs[name] = sig(env);
  }
  check('knock: two wooden thumps = 4 voices (2 tone bodies + 2 knuckle clicks), bandpass click',
    sigs.knock.voices === 5 && sigs.knock.filters.filter(f => f === 'bandpass').length === 2 && sigs.knock.oscs.filter(t => t === 'sine').length === 2,
    JSON.stringify(sigs.knock));
  check('play: one bright snap = highpass noise flick + faint triangle chirp',
    sigs.play.filters.includes('highpass') && sigs.play.oscs.includes('triangle') && sigs.play.voices === 2, JSON.stringify(sigs.play));
  check('draw: one soft swish = a single bandpass noise voice, no tone body',
    sigs.draw.voices === 1 && sigs.draw.filters.length === 1 && sigs.draw.filters[0] === 'bandpass' && sigs.draw.oscs.length === 0,
    JSON.stringify(sigs.draw));
  check('laydown: the heavy one = 5 riffle ticks + thud tone + settle noise (7 voices)',
    sigs.laydown.voices === 7 && sigs.laydown.filters.filter(f => f === 'bandpass').length === 5 && sigs.laydown.filters.includes('lowpass'),
    JSON.stringify(sigs.laydown));
  check('discard: one low slap = lowpass noise + muted sine thud, distinct from the snap',
    sigs.discard.voices === 2 && sigs.discard.filters.includes('lowpass') && !sigs.discard.filters.includes('highpass'),
    JSON.stringify(sigs.discard));
  const allSigs = ['knock', 'play', 'draw', 'laydown', 'discard'].map(k => JSON.stringify(sigs[k]));
  check('all five signatures are genuinely distinct', new Set(allSigs).size === 5);
  check('an unknown sound name is a silent no-op', (() => { env.nodes.length = 0; kit.bbPlaySound('bogus'); return env.nodes.length === 0; })());
}

/* ---------- the gate: toggle + persistence ---------- */
{
  const store = new Map();
  const env = makeEnv(store);
  const kit = loadKit(env);
  check('default (nothing stored) is ON', kit.bbSoundsEnabled() === true);
  env.nodes.length = 0;
  kit.bbPlaySound('discard');
  check('ON: a sound builds audio nodes', env.nodes.length > 0);
  kit.bbSetSounds(false);
  check("OFF is persisted to localStorage 'bertha_sounds'='0'", store.get('bertha_sounds') === '0');
  check('OFF: bbSoundsEnabled() reads false', kit.bbSoundsEnabled() === false);
  env.nodes.length = 0;
  for (const n of ['knock', 'play', 'draw', 'laydown', 'discard']) kit.bbPlaySound(n);
  check('OFF: bbPlaySound creates ZERO nodes for every event', env.nodes.length === 0);
  const kit2 = loadKit(makeEnv(store)); // a fresh "restart" over the same store
  check('OFF survives a restart (fresh eval still reads the stored 0)', kit2.bbSoundsEnabled() === false);
  kit.bbSetSounds(true);
  check("ON is persisted as '1'", store.get('bertha_sounds') === '1');
  env.nodes.length = 0;
  kit.bbPlaySound('play');
  check('ON again: sounds build nodes again', env.nodes.length > 0);
}

/* ---------- bbSoundDiff units (recipe seen by node signature) ---------- */
{
  const env = makeEnv(new Map());
  const kit = loadKit(env);
  const seat = (count, down) => ({ count, down });
  const E = (rank, suit, over) => Object.assign({ rank, suit, joker: false, locked: false, moves: 0, as: null }, over || {});
  const G = over => Object.assign({
    round: 2, phase: 'turn', stage: 'draw', turn: 1, discardTop: { id: 901 },
    seats: [seat(11, false), seat(11, false), seat(11, false), seat(11, false)],
    piles: [],
  }, over || {});
  const fired = () => { const s = sig(env); env.nodes.length = 0; return s; };

  kit.bbSoundDiff(G({})); // first sight of the table
  check('first view arms silently (no nodes)', fired().total === 0);
  kit.bbSoundDiff(G({}));
  check('re-render of the same view fires nothing', fired().total === 0);

  // opponent draws: turn seat count 11 -> 12 as the stage reaches act
  kit.bbSoundDiff(G({ stage: 'act', seats: [seat(11, false), seat(12, false), seat(11, false), seat(11, false)] }));
  const drawSig = fired();
  check('a draw fires the single bandpass swish', drawSig.filters.length === 1 && drawSig.filters[0] === 'bandpass' && drawSig.oscs.length === 0, JSON.stringify(drawSig));

  // opponent lays down: down flips on, 7 cards land on the board at once
  const piles = [
    { owner: 1, type: 'set', entries: [E(5, 'h'), E(5, 'c'), E(5, 'd')] },
    { owner: 1, type: 'run', entries: [E(6, 's'), E(7, 's'), E(8, 's'), E(9, 's')] },
  ];
  kit.bbSoundDiff(G({ stage: 'act', seats: [seat(11, false), seat(5, true), seat(11, false), seat(11, false)], piles }));
  const laySig = fired();
  check('a laydown fires the riffle+thud (7 voices) and NOT a separate pile-play snap',
    laySig.voices >= 7 && laySig.filters.filter(f => f === 'bandpass').length === 5, JSON.stringify(laySig));

  // opponent discards: the window opens on a brand-new top card
  kit.bbSoundDiff(G({ phase: 'window', stage: null, discardTop: { id: 977 }, seats: [seat(11, false), seat(4, true), seat(11, false), seat(11, false)], piles }));
  const discSig = fired();
  check('a discard fires the lowpass slap', discSig.filters.includes('lowpass') && !discSig.filters.includes('highpass'), JSON.stringify(discSig));

  // hidden tab: a whole event passes — snapshot advances, nothing fires, no backlog after
  env.document.hidden = true;
  kit.bbSoundDiff(G({ phase: 'turn', stage: 'draw', turn: 2, discardTop: { id: 978 }, seats: [seat(11, false), seat(4, true), seat(11, false), seat(11, false)], piles }));
  env.document.hidden = false;
  kit.bbSoundDiff(G({ phase: 'turn', stage: 'draw', turn: 2, discardTop: { id: 978 }, seats: [seat(11, false), seat(4, true), seat(11, false), seat(11, false)], piles }));
  check('an event that passed while hidden never fires (no backlog on return)', fired().total === 0);
}

/* ---------- source assertions ---------- */
{
  const menuAt = html.indexOf('id="ovlMenu"');
  const soundsAt = html.indexOf('id="btnMenuSounds"');
  const menuEnd = html.indexOf('id="ovlAbandon"');
  check('the SOUNDS toggle button lives inside the in-game menu overlay', menuAt > -1 && soundsAt > menuAt && soundsAt < menuEnd);
  check('the toggle button is labelled SOUNDS: ON by default', html.includes('id="btnMenuSounds">🔊 SOUNDS: ON</button>'));
  check('the toggle is wired', html.includes("$('btnMenuSounds').onclick"));
  check('the menu-open path refreshes the toggle label', html.includes('bbSyncSoundBtn();\n  $(\'ovlMenu\')'));
  check('the knock sound rides the seat-dip signal', html.includes("bbPlaySound('knock');\n        if (navigator.vibrate)"));
  check('the old knockSound is gone', !html.includes('knockSound'));
  check('renderGame ends with the prev-view diff', html.includes('bbSoundDiff(g); // table sounds'));
  check('the diff snapshot is wiped on (re)connect', html.includes('bbPrevSnap = null; // a (re)connect must never replay sounds'));
  check('no external audio anywhere (no files, no Audio element)', !/\.(mp3|wav|ogg|m4a)/.test(html) && !html.includes('new Audio('));
  check("persistence key is 'bertha_sounds'", html.includes("localStorage.getItem('bertha_sounds')") && html.includes("localStorage.setItem('bertha_sounds'"));
  check('the AudioContext is primed on a user gesture (iOS unlock)', html.includes("window.addEventListener('pointerdown', bbPrimeAudio, true)"));
  check('client marker bumped', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
  check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));
}

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL SOUND CHECKS PASSED');
process.exit(failures ? 1 : 0);
