#!/usr/bin/env node
/* Live-DOM checks for table sounds at a real 390x844 phone viewport.
   bbPlaySound (the kit's single entry) is replaced with a spy, then
   staged view transitions are driven through the real renderGame:
   - the first render of a table arms the diff silently, and a
     re-render of the SAME view fires nothing;
   - an opponent draw / laydown / pile play / discard / knock each
     fire exactly one call with the right name (a laydown does NOT
     also fire the pile-play snap);
   - a simulated reconnect (snapshot wiped, state replayed) fires
     nothing, and an event that passes while the tab is hidden never
     fires on return (no backlog);
   - then the spy is swapped back for the REAL bbPlaySound behind a
     counting fake AudioContext: the in-game MENU's SOUNDS toggle
     flips the label, persists 'bertha_sounds' in localStorage, and
     gates the real entry — OFF stages an event with zero audio
     nodes created, ON restores them (the toggle's own feedback snap
     included). The menu's other items are untouched.
   Run: node scripts/geometry-sounds.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('/home/hatch/workspace/dev-tools/node_modules/playwright');

const PUB = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(PUB, p);
  if (!f.startsWith(PUB) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const seat = (name, count, down, isBot) => ({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [], substituted: false, booted: false, ready: false });
  const HAND = [C(1,3,'s'), C(2,5,'h'), C(3,7,'d'), C(4,9,'c'), C(5,11,'s'), C(6,13,'h'), C(7,2,'d'), C(8,4,'c'), C(9,6,'s'), C(10,8,'h'), C(11,10,'d')];
  const H7 = C(901, 7, 'h'), AS = C(900, 1, 's'), KD = C(902, 13, 'd'), QC = C(903, 12, 'c');
  const E = (rank, suit, over) => Object.assign({ rank, suit, joker: false, locked: false, moves: 0, as: null }, over || {});
  function baseGame(over) {
    return Object.assign({
      round: 2, maxRound: 7, contract: '1 set of 3 + 1 run of 4', phase: 'turn', turn: 1, stage: 'draw',
      playsLeft: 0, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 0,
      deckCount: 40, discardTop: H7, discardLive: true, flipCard: null,
      lastDiscard: H7, lastDiscardKind: 'discard', lastDiscardTaker: null,
      window: null,
      seats: [seat('Kyle', 11, false, false), seat('Tammy Two-Shoes', 11, false, true), seat('Han Slav', 11, false, true), seat('Betsy Bear', 11, false, true)],
      piles: [], myHand: HAND.slice(),
    }, over || {});
  }
  const TAMMY_DOWN = [
    { owner: 1, type: 'set', entries: [E(5,'h'), E(5,'c'), E(5,'d')] },
    { owner: 1, type: 'run', entries: [E(6,'s'), E(7,'s'), E(8,'s'), E(9,'s')] },
  ];
  const TAMMY_DOWN_PLAYED = [
    { owner: 1, type: 'set', entries: [E(5,'h'), E(5,'c'), E(5,'d'), E(5,'s')] },
    { owner: 1, type: 'run', entries: [E(6,'s'), E(7,'s'), E(8,'s'), E(9,'s')] },
  ];
  const counts = (a, b, c, d) => [seat('Kyle', a, false, false), seat('Tammy Two-Shoes', b, b <= 5, true), seat('Han Slav', c, false, true), seat('Betsy Bear', d, false, true)];
  window.__S = {
    s0: () => baseGame({}),
    s1draw: () => baseGame({ stage: 'act', seats: counts(11, 12, 11, 11) }),
    s2down: () => baseGame({ stage: 'act', seats: counts(11, 5, 11, 11), piles: TAMMY_DOWN }),
    s3play: () => baseGame({ stage: 'act', seats: counts(11, 4, 11, 11), piles: TAMMY_DOWN_PLAYED }),
    s4disc: () => baseGame({ phase: 'window', stage: null, discardTop: AS, lastDiscard: AS, seats: counts(11, 4, 11, 11), piles: TAMMY_DOWN_PLAYED, window: { discarder: 1, nextSeat: 2, knocks: [], card: AS } }),
    s5knock: () => baseGame({ phase: 'window', stage: null, discardTop: AS, lastDiscard: AS, seats: counts(11, 4, 11, 11), piles: TAMMY_DOWN_PLAYED, window: { discarder: 1, nextSeat: 2, knocks: [2], card: AS } }),
    s6disc: () => baseGame({ phase: 'window', stage: null, discardTop: KD, lastDiscard: KD, seats: counts(11, 4, 10, 11), piles: TAMMY_DOWN_PLAYED, window: { discarder: 2, nextSeat: 3, knocks: [], card: KD } }),
    s7disc: () => baseGame({ phase: 'window', stage: null, discardTop: QC, lastDiscard: QC, seats: counts(11, 4, 10, 10), piles: TAMMY_DOWN_PLAYED, window: { discarder: 3, nextSeat: 0, knocks: [], card: QC } }),
  };
  window.__snd = [];
  window.__realPlay = window.bbPlaySound;
  window.bbPlaySound = n => { window.__snd.push(n); };
  window.__setState = game => { view = { mode: 'single', you: 0, game }; selected = new Set(); selOrder = []; show('scr-game'); renderGame(); };
  window.__calls = () => window.__snd.slice();
  window.__clear = () => { window.__snd = []; };
  window.__wipeSnap = () => { bbPrevSnap = null; };
  window.__setHidden = h => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); };
  window.__installFakeAC = () => {
    window.__acNodes = 0;
    class FakeAC {
      constructor() { this.currentTime = 0; this.sampleRate = 44100; this.state = 'running'; this.destination = {}; }
      resume() { this.state = 'running'; }
      createGain() { window.__acNodes++; return { gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
      createOscillator() { window.__acNodes++; return { type: '', frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, start() {}, stop() {} }; }
      createBiquadFilter() { window.__acNodes++; return { type: '', Q: { value: 1 }, frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
      createBufferSource() { window.__acNodes++; return { buffer: null, loop: false, connect() {}, start() {}, stop() {} }; }
      createBuffer(c, len) { return { getChannelData: () => new Float32Array(len) }; }
    }
    window.AudioContext = FakeAC;
    bbCtx = null; bbMaster = null; bbNoiseBuf = null;
    window.bbPlaySound = window.__realPlay;
  };
`;

(async () => {
  await new Promise(res => server.listen(8997, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', e => { check('no page errors', false, String(e).slice(0, 200)); });
  await page.goto('http://127.0.0.1:8997/', { waitUntil: 'load' });
  await page.evaluate(FIXTURE);
  const S = name => page.evaluate(n => { window.__clear(); window.__setState(window.__S[n]()); return window.__calls(); }, name);
  const calls = () => page.evaluate(() => window.__calls());

  /* ---- event mapping through the spy ---- */
  check('first render of a table: silent (diff arms)', eq(await S('s0'), []));
  check('re-render of the same view: silent', eq(await S('s0'), []));
  check("opponent draw fires exactly one 'draw'", eq(await S('s1draw'), ['draw']), JSON.stringify(await calls()));
  check("opponent laydown fires exactly one 'laydown' (no pile-play snap on top)", eq(await S('s2down'), ['laydown']));
  check("opponent pile play fires exactly one 'play'", eq(await S('s3play'), ['play']));
  check("opponent discard fires exactly one 'discard'", eq(await S('s4disc'), ['discard']));
  check("a knock in the window fires exactly one 'knock'", eq(await S('s5knock'), ['knock']));
  check('re-render of the knock state: no second knock', eq(await S('s5knock'), []));

  /* ---- reconnect replay: wipe the snapshot, replay the same state ---- */
  await page.evaluate(() => { window.__wipeSnap(); window.__clear(); window.__setState(window.__S.s5knock()); });
  check('state replayed after a reconnect: silent', eq(await calls(), []));
  check('…and the next identical render stays silent', eq(await S('s5knock'), []));

  /* ---- hidden tab: the event passes silently, no backlog on return ---- */
  await page.evaluate(() => { window.__setHidden(true); window.__clear(); window.__setState(window.__S.s6disc()); });
  check('a discard that lands while hidden: silent', eq(await calls(), []));
  await page.evaluate(() => { window.__setHidden(false); window.__clear(); window.__setState(window.__S.s6disc()); });
  check('back in the foreground, same state: still silent (no backlog)', eq(await calls(), []));

  /* ---- the real entry point + the MENU toggle ---- */
  await page.evaluate(() => window.__installFakeAC());
  await page.click('#btnGameMenu');
  const menuState1 = await page.evaluate(() => ({
    label: document.getElementById('btnMenuSounds').textContent,
    stored: localStorage.getItem('bertha_sounds'),
    hasResume: !!document.getElementById('btnResume'),
    hasSave: !!document.getElementById('btnMenuSave'),
    hasQuit: !!document.getElementById('btnMenuQuit'),
    menuOn: document.getElementById('ovlMenu').classList.contains('on'),
  }));
  check('menu opens with SOUNDS: ON by default (nothing stored yet)', menuState1.label === '🔊 SOUNDS: ON' && menuState1.stored === null, JSON.stringify(menuState1));
  check('the menu’s other items are untouched (Resume / Save / Quit all present)', menuState1.hasResume && menuState1.hasSave && menuState1.hasQuit && menuState1.menuOn);

  await page.click('#btnMenuSounds');
  const offState = await page.evaluate(() => ({ label: document.getElementById('btnMenuSounds').textContent, stored: localStorage.getItem('bertha_sounds'), nodes: window.__acNodes }));
  check('toggle OFF: label flips and localStorage persists 0', offState.label === '🔇 SOUNDS: OFF' && offState.stored === '0', JSON.stringify(offState));
  await page.click('#btnResume');
  const offBase = await page.evaluate(() => window.__acNodes);
  await page.evaluate(() => window.__setState(window.__S.s7disc()));
  const offAfter = await page.evaluate(() => window.__acNodes);
  check('OFF: a staged discard creates ZERO audio nodes through the real entry point', offAfter === offBase, offBase + ' -> ' + offAfter);

  await page.click('#btnGameMenu');
  await page.click('#btnMenuSounds');
  const onState = await page.evaluate(() => ({ label: document.getElementById('btnMenuSounds').textContent, stored: localStorage.getItem('bertha_sounds'), nodes: window.__acNodes }));
  check('toggle ON: label flips back, localStorage persists 1, and the feedback snap actually sounded (nodes built)',
    onState.label === '🔊 SOUNDS: ON' && onState.stored === '1' && onState.nodes > offAfter, JSON.stringify(onState));
  await page.click('#btnResume');
  const onBase = await page.evaluate(() => window.__acNodes);
  await page.evaluate(() => { window.__wipeSnap(); window.__setState(window.__S.s7disc()); window.__setState(window.__S.s6disc()); });
  const onAfter = await page.evaluate(() => window.__acNodes);
  check('ON again: the next real event sounds through the real entry point', onAfter > onBase, onBase + ' -> ' + onAfter);

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL GEOMETRY-SOUND CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(1); });
