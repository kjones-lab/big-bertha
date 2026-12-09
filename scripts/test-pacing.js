#!/usr/bin/env node
/* Automated checks for the PACING changes (Item 6):
   (a) Flip race: a 1.2s "reveal beat" after the flip card shows during
       which NO knock (human or bot) is accepted; bot flip-knocks then
       wait a random 2.8-4.5s after the beat. Same beat on the resume
       re-kick (kickFlip is the only flip starter).
   (b) Knock window: bot MINE! waits a random 2.2-3.5s and bot knock
       registrations a random 1.8-4.2s, both clamped inside the 5s
       window. All delays are named constants, env-overridable.
   Parts: source assertions, extracted-function timing units with a
   delay-capturing `later`, and a real-WebSocket run against a spawned
   server with the env knobs turned down.
   Run: node scripts/test-pacing.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));

const root = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
function sliceBetween(src, beginMark, endMark, label) {
  const b = src.indexOf(beginMark), e = src.indexOf(endMark);
  if (b < 0 || e < 0 || e <= b) { console.error('FAIL: ' + label + ' markers not found'); process.exit(1); }
  return src.slice(b, e);
}
function fnBody(src, sig, label) {
  const b = src.indexOf(sig);
  if (b < 0) { console.error('FAIL: ' + label + ' not found'); process.exit(1); }
  const next = src.indexOf('\nfunction ', b + sig.length);
  return src.slice(b, next < 0 ? undefined : next);
}

/* ============ Source assertions ============ */
check('flip beat constant (env BERTHA_FLIP_BEAT_MS, default 1200)',
  serverSrc.includes('const FLIP_BEAT_MS = Math.max(0, Number(process.env.BERTHA_FLIP_BEAT_MS) || 1200);'));
check('bot flip-knock constants (2800/4500)',
  serverSrc.includes('const BOT_FLIP_MIN_MS = Math.max(0, Number(process.env.BERTHA_BOT_FLIP_MIN_MS) || 2800);') &&
  serverSrc.includes('const BOT_FLIP_MAX_MS = Math.max(BOT_FLIP_MIN_MS, Number(process.env.BERTHA_BOT_FLIP_MAX_MS) || 4500);'));
check('bot MINE! constants (2200/3500)',
  serverSrc.includes('const BOT_MINE_MIN_MS = Math.max(0, Number(process.env.BERTHA_BOT_MINE_MIN_MS) || 2200);') &&
  serverSrc.includes('const BOT_MINE_MAX_MS = Math.max(BOT_MINE_MIN_MS, Number(process.env.BERTHA_BOT_MINE_MAX_MS) || 3500);'));
check('bot knock constants (1800/4200)',
  serverSrc.includes('const BOT_KNOCK_MIN_MS = Math.max(0, Number(process.env.BERTHA_BOT_KNOCK_MIN_MS) || 1800);') &&
  serverSrc.includes('const BOT_KNOCK_MAX_MS = Math.max(BOT_KNOCK_MIN_MS, Number(process.env.BERTHA_BOT_KNOCK_MAX_MS) || 4200);'));
const kickFlipBody = fnBody(serverSrc, 'function kickFlip', 'kickFlip');
check('kickFlip sets the beat and delays bots by beat + random range',
  kickFlipBody.includes('game.flipBeat = true;') &&
  kickFlipBody.includes('FLIP_BEAT_MS + R(BOT_FLIP_MIN_MS, BOT_FLIP_MAX_MS)') &&
  kickFlipBody.includes('later(game, FLIP_BEAT_MS, () => { game.flipBeat = false;'));
const flipKnockBody = fnBody(serverSrc, 'function flipKnock', 'flipKnock');
check('flipKnock refuses knocks during the beat (ignored, not queued)',
  flipKnockBody.includes("if (game.phase !== 'flip') return;") &&
  flipKnockBody.includes('if (game.flipBeat) return; // reveal beat: a knock now is ignored, not queued'));
const kickWindowBody = fnBody(serverSrc, 'function kickWindow', 'kickWindow');
check('kickWindow: bot MINE! waits BOT_MINE range, clamped inside the window',
  kickWindowBody.includes('Math.min(R(BOT_MINE_MIN_MS, BOT_MINE_MAX_MS), 4400)'));
check('kickWindow: bot knocks wait BOT_KNOCK range, clamped inside the window',
  kickWindowBody.includes('Math.min(R(BOT_KNOCK_MIN_MS, BOT_KNOCK_MAX_MS), 4600)'));
check('kickWindow: the 5s human window itself is unchanged',
  kickWindowBody.includes('later(game, 5000, () => {') &&
  fnBody(serverSrc, 'function openWindow', 'openWindow').includes('endsAt: Date.now() + 5000'));
check('new games start with no beat pending', serverSrc.includes('liveDiscardId: null, flipBeat: false,'));

/* ============ Extracted timing units ============ */
const mainBlock = sliceBetween(serverSrc, 'function doFlip', 'function botTakeTurn', 'main block');
const prelude = `
  const timers = [];
  function later(game, ms, fn) { timers.push({ ms, fn }); return timers.length; }
  const FLIP_BEAT_MS = 300, BOT_FLIP_MIN_MS = 500, BOT_FLIP_MAX_MS = 900, BOT_MINE_MIN_MS = 600, BOT_MINE_MAX_MS = 900, BOT_KNOCK_MIN_MS = 500, BOT_KNOCK_MAX_MS = 800;
  let rMode = 'min';
  const R = (a, b) => rMode === 'min' ? a : b;
  function shuffle(a) { return a; }
  function broadcastRoom() {}
  function seatBotControlled(s) { return !!s.bot; }
  function findGroupings() { return []; } // real assessClaim runs in-slice; grouping search is out of scope here
  const CONTRACTS = [{ groups: [{ type: 'set', n: 3 }, { type: 'set', n: 3 }] }];
  function clearIdleTimer() {}
  function armIdleTimer() {}
  function boardPiles() { return []; }
  function cardPoints(c) { if (c.joker) return 50; if (c.rank === 1) return 20; if (c.rank >= 11) return 10; return c.rank; }
  function handPoints(h) { return h.reduce((t, c) => t + cardPoints(c), 0); }
  function botTakeTurn() {}
  function maybeFlip() {}
  const store = { accounts: {} };
  function saveStore() {}
`;
const H = new Function('crypto', prelude + mainBlock + `
  return { doFlip, kickFlip, flipKnock, kickWindow, __timers: timers, __setR: m => { rMode = m; } };
`)(require('crypto'));

const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
function bareSeat(bot) {
  return { hand: [], piles: [], down: false, ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: bot, bot, connected: true, quit: false, substituted: false, acct: null };
}
function bareGame(seats) {
  const game = {
    room: null, mode: 'single', round: 1, dealer: 3, phase: 'arrange',
    seats, deck: [], discardPile: [], lastDiscard: null, lastDiscardTaker: null, lastDiscardKind: null, flipId: null, flipCard: null, liveDiscardId: null, flipBeat: false,
    turn: -1, stage: 'draw', playsLeft: 0, laidThisTurn: false,
    drawnId: null, drawnFromPile: false, mustDeck: false, flipAvailable: null,
    window: null, outSeat: -1, timers: [], track: { takes: {}, knockInterest: {}, discards: [] },
    snapshots: [], ended: false, paused: false,
  };
  game.room = { code: null, public: false, mode: 'single', phase: 'game', hostSeat: 0, seats, game };
  return game;
}

/* ---- flip: beat + bot delays ---- */
{
  H.__setR('min');
  H.__timers.length = 0;
  const seats = [bareSeat(false), bareSeat(true), bareSeat(true), bareSeat(false)];
  seats[1].hand = [C(21, 5, 'd'), C(22, 5, 'c'), C(23, 9, 's')]; // a pair of 5s: the real assessClaim wants the 5♥ flip
  seats[2].hand = [C(24, 5, 's'), C(25, 5, 'd'), C(26, 11, 'c')];
  const g = bareGame(seats);
  g.deck = [C(3, 2, 'c'), C(2, 9, 'd'), C(1, 5, 'h')]; // pop() flips the 5♥
  H.doFlip(g); // the real flow: sets the phase, then kickFlip arms the race
  const delays = H.__timers.map(t => t.ms);
  check('flip: beat flag is up right after the flip', g.flipBeat === true && g.phase === 'flip');
  check('flip: a beat-clearing timer is armed at exactly the beat', delays.includes(300), 'delays=' + delays.join(','));
  const botDelays = delays.filter(d => d !== 300 && d !== 7000);
  check('flip: every bot flip-knock waits beat + BOT_FLIP_MIN (800)', botDelays.length >= 1 && botDelays.every(d => d === 800), 'bot delays=' + botDelays.join(','));
  check('flip: the 7s no-knock fallback is unchanged', delays.includes(7000));
  // fire the beat timer -> beat clears; then a bot timer -> the bot takes it
  H.__timers.find(t => t.ms === 300).fn();
  check('flip: beat clears when its timer fires', g.flipBeat === false);
  H.__timers.find(t => t.ms === 800).fn();
  check('flip: after beat + delay the bot flip-knock lands', g.phase === 'turn' && seats[g.turn].hand.some(c => c.id === g.flipId || c.rank === 5),
    'phase=' + g.phase + ' turn=' + g.turn);
}
{
  H.__setR('max');
  H.__timers.length = 0;
  const seats = [bareSeat(false), bareSeat(true), bareSeat(true), bareSeat(false)];
  seats[1].hand = [C(21, 5, 'd'), C(22, 5, 'c'), C(23, 9, 's')];
  seats[2].hand = [C(24, 5, 's'), C(25, 5, 'd'), C(26, 11, 'c')];
  const g = bareGame(seats);
  g.deck = [C(2, 9, 'd'), C(1, 5, 'h')]; // pop() flips the 5♥
  H.doFlip(g);
  const botDelays = H.__timers.map(t => t.ms).filter(d => d !== 300 && d !== 7000);
  check('flip: with max rolls, bot flip-knocks wait beat + BOT_FLIP_MAX (1200)', botDelays.length >= 1 && botDelays.every(d => d === 1200), 'bot delays=' + botDelays.join(','));
}

/* ---- flipKnock gate: human knock during the beat is ignored ---- */
{
  const seats = [bareSeat(false), bareSeat(false), bareSeat(false), bareSeat(false)];
  const g = bareGame(seats);
  const flip = C(9, 7, 's');
  g.phase = 'flip'; g.flipCard = flip; g.flipId = 9; g.discardPile = [flip]; g.liveDiscardId = 9; g.flipBeat = true;
  H.flipKnock(g, 2);
  check('flipKnock: a knock DURING the beat is ignored (no take, still flip phase)',
    g.phase === 'flip' && seats[2].hand.length === 0);
  g.flipBeat = false;
  H.flipKnock(g, 2);
  check('flipKnock: the same knock AFTER the beat wins the flip',
    g.phase === 'turn' && g.turn === 2 && seats[2].hand.some(c => c.id === 9));
}

/* ---- window: bot MINE!/knock delays ---- */
for (const mode of ['min', 'max']) {
  H.__setR(mode);
  H.__timers.length = 0;
  const seats = [bareSeat(false), bareSeat(true), bareSeat(true), bareSeat(false)];
  const g = bareGame(seats);
  g.phase = 'window';
  g.window = { discarder: 0, nextSeat: 1, knocks: [], mineUsed: false, card: C(5, 9, 'h') };
  g.lastDiscard = g.window.card; g.liveDiscardId = 5;
  H.kickWindow(g);
  const delays = H.__timers.map(t => t.ms);
  const mine = mode === 'min' ? 600 : 900, knock = mode === 'min' ? 500 : 800;
  check('window (' + mode + ' rolls): bot MINE! lands at ' + mine + 'ms (inside [600,900], before the 5s expiry)',
    delays.includes(mine) && mine >= 600 && mine < 5000, 'delays=' + delays.join(','));
  check('window (' + mode + ' rolls): bot knock lands at ' + knock + 'ms (inside [500,800], before the 5s expiry)',
    delays.includes(knock) && knock >= 500 && knock < 5000, 'delays=' + delays.join(','));
  check('window (' + mode + ' rolls): window resolution still at 5000ms', delays.includes(5000));
  check('window (' + mode + ' rolls): no bot timer for the human seat', delays.length === 3, 'timers=' + delays.length);
}

/* ============ Live WebSocket: human knock vs the beat ============ */
const PORT = 8930 + Math.floor(Math.random() * 400);
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function waitHttp(port, tries) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch('http://127.0.0.1:' + port + '/healthz'); if (r.ok) return true; } catch (e) {}
    await sleep(150);
  }
  return false;
}
class Client {
  constructor(port) {
    this.ws = new WebSocket('ws://127.0.0.1:' + port);
    this.msgs = [];
    this.waiters = [];
    this.ws.on('message', d => {
      let m; try { m = JSON.parse(d); } catch (e) { return; }
      this.msgs.push(m);
      this.waiters = this.waiters.filter(w => !w(m));
    });
  }
  open() { return new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  waitFor(pred, ms, label) {
    const hit = this.msgs.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error('timeout: ' + label)), ms || 6000);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(to); res(m); return true; } return false; });
    });
  }
  lastState() { const ss = this.msgs.filter(m => m.t === 'state'); return ss[ss.length - 1]; }
  close() { try { this.ws.close(); } catch (e) {} }
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-pace-'));
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir,
      BERTHA_FLIP_BEAT_MS: '300', BERTHA_BOT_FLIP_MIN_MS: '500', BERTHA_BOT_FLIP_MAX_MS: '700' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d; });
  child.stderr.on('data', d => { serverLog += d; });
  try {
    check('live: server boots', await waitHttp(PORT, 40), serverLog.slice(-200));
    const c = new Client(PORT);
    await c.open();
    c.send({ t: 'createAccount', name: 'Pacer' });
    const auth = await c.waitFor(m => m.t === 'authed', 6000, 'authed');
    check('live: account created', !!auth.acct);
    c.send({ t: 'startSingle' }); // solo rooms start the game immediately
    const arr = await c.waitFor(m => m.t === 'state' && m.view && m.view.game && m.view.game.phase === 'arrange', 6000, 'arrange');
    check('live: solo game reaches arrange', !!arr);
    const t0 = Date.now();
    c.send({ t: 'ready' });
    const flip = await c.waitFor(m => m.t === 'state' && m.view && m.view.game && m.view.game.phase === 'flip', 6000, 'flip state');
    const flipAt = Date.now() - t0;
    check('live: flip card revealed', !!flip && !!flip.view.game.flipCard, 'flip state after ~' + flipAt + 'ms');
    // Knock IMMEDIATELY — inside the 300ms beat. Must be ignored.
    c.send({ t: 'knock' });
    await sleep(200);
    let st = c.lastState();
    check('live: knock during the beat is ignored (still flip phase, hand still 11)',
      st.view.game.phase === 'flip' && st.view.game.myHand.length === 11,
      'phase=' + st.view.game.phase + ' hand=' + st.view.game.myHand.length);
    // Wait until the beat is surely over (300ms) but before any bot can
    // fire (beat + 500ms minimum = 800ms), then knock again.
    const elapsed = Date.now() - t0;
    if (elapsed < 500) await sleep(500 - elapsed);
    c.send({ t: 'knock' });
    const won = await c.waitFor(m => m.t === 'state' && m.view && m.view.game && m.view.game.phase === 'turn', 6000, 'turn after beat knock');
    check('live: knock after the beat wins the flip and starts my turn',
      won.view.game.turn === won.view.you && won.view.game.myHand.length === 12,
      'turn=' + won.view.game.turn + ' you=' + won.view.you + ' hand=' + won.view.game.myHand.length);
    const botTookFirst = c.msgs.some(m => m.t === 'state' && m.view && m.view.game &&
      m.view.game.phase === 'turn' && m.view.game.turn !== m.view.you);
    check('live: no bot snatched the flip before the human post-beat knock', !botTookFirst);
    c.close();
  } catch (e) {
    check('live run completed (' + e.message + ')', false, serverLog.slice(-300));
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})();
