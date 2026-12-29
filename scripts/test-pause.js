#!/usr/bin/env node
/* Automated checks for the away behavior release:
   FIX 1 (covered by test-handfit.js): grey means DEAD only.
   FIX 2: leaving the app mid-game.
     - Solo (exactly one human): the game PAUSES solid — timers cleared,
       nothing advances — and stays paused after reconnect until the
       player sends {t:'resume'}; resume re-kicks the interrupted phase.
     - Multiplayer (2+ humans): no pause; INACTIVITY (no interaction —
       any act/knock/mine/ready/chat) drives substitution. The idle
       clock (BERTHA_IDLE_MS, default 30000) runs only while the game
       waits on the player: their own turn, or arrange (all humans at
       once). On lapse a bot SUBSTITUTES (name gains a " (Bot)" suffix
       in views; takes the current turn / marks READY in arrange), and
       BOOT_MS after substitution (BERTHA_BOOT_MS, default 180000) the
       player is BOOTED: −2 rank exactly once, no record, permanent bot.
       TAKE BACK CONTROL — or any interaction — reclaims pre-boot.
       End-of-game reconciliation is unit-tested below.
   ADMIN: the ACTIVE USERS payload carries inGame per account (seated in
   a game in progress; lobby-only / no room / finished game = false),
   and the client renders a 🎮 IN GAME badge only for those users.
   Parts 1-2 drive extracted real code; part 3 drives a REAL server over
   WebSocket (spawned locally with BERTHA_FAST=1 and short idle/boot clocks).
   Run: node scripts/test-pause.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
function block(src, beginMark, endMark, label) {
  const b = src.indexOf(beginMark), e = src.indexOf(endMark);
  if (b < 0 || e < 0 || e <= b) { console.error('FAIL: ' + label + ' markers not found'); process.exit(1); }
  return src.slice(b, e + endMark.length);
}
function fnBody(src, sig, label) {
  const b = src.indexOf(sig);
  if (b < 0) { console.error('FAIL: ' + label + ' not found'); process.exit(1); }
  const next = src.indexOf('\nfunction ', b + sig.length);
  return src.slice(b, next < 0 ? undefined : next);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ================= 1. Client pause overlay ================= */
const pauseSrc = block(html, '/* PAUSE-BEGIN', '/* PAUSE-END */', 'PAUSE');
{
  const { bbPauseVisible } = new Function(pauseSrc + '\nreturn { bbPauseVisible };')();
  check('pause visible: in-game view with paused:true', bbPauseVisible({ inGame: true, game: { paused: true } }) === true);
  check('pause hidden: in-game view with paused:false', bbPauseVisible({ inGame: true, game: { paused: false } }) === false);
  check('pause hidden: in-game view without the flag (older state)', bbPauseVisible({ inGame: true, game: {} }) === false);
  check('pause hidden: lobby view', bbPauseVisible({ inGame: false, phase: 'lobby' }) === false);
  check('pause hidden: null view', bbPauseVisible(null) === false);

  // drive the real syncPauseOverlay against a DOM stub
  const classes = new Set();
  const el = { classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
    toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : !!force; if (on) classes.add(c); else classes.delete(c); return on; } } };
  const $ = id => (id === 'ovlPause' ? el : undefined);
  const mk = view => new Function('$', 'view', pauseSrc + '\nreturn { syncPauseOverlay };')($, view);
  mk({ inGame: true, game: { paused: true } }).syncPauseOverlay();
  check('syncPauseOverlay shows the overlay for a paused solo view', classes.has('on'));
  mk({ inGame: true, game: { paused: false } }).syncPauseOverlay();
  check('syncPauseOverlay hides the overlay when a non-paused state arrives', !classes.has('on'));
  mk({ inGame: true, game: { paused: true } }).syncPauseOverlay();
  mk(null).syncPauseOverlay();
  check('syncPauseOverlay hides the overlay when the view is gone', !classes.has('on'));
}
check('pause overlay element exists with the pause symbol and a continue button',
  html.includes('id="ovlPause"') && html.includes('⏸') && html.includes('id="btnResumeGame"') && html.includes('TAP TO CONTINUE'));
check('pause overlay rides above the other overlays', /#ovlPause\{z-index:130;\}/.test(html));
check('continue button sends the resume action', html.includes("$('btnResumeGame').onclick = () => { send({ t: 'resume' }); };"));
check('render() syncs the pause overlay on game states', html.includes("if (view.inGame) { show('scr-game'); renderGame(); syncPauseOverlay(); }"));
check('render() clears the pause overlay on the lobby', html.includes("if (view.phase === 'lobby') { $('ovlPause').classList.remove('on'); if (boardOn) bbSetBoard(false); renderLobby(); return; }"));

/* ================= 2. Server unit pieces ================= */
check('idle window is a named constant from BERTHA_IDLE_MS with a 30000 default',
  serverSrc.includes('const IDLE_MS = Math.max(0, Number(process.env.BERTHA_IDLE_MS) || 30000);'));
check('boot delay is a named constant from BERTHA_BOOT_MS with a 180000 default',
  serverSrc.includes('const BOOT_MS = Math.max(0, Number(process.env.BERTHA_BOOT_MS) || 180000);'));
check('seatBotControlled keys off substitution/boot, never raw disconnection',
  !fnBody(serverSrc, 'function seatBotControlled', 'seatBotControlled').includes('!seat.connected') &&
  fnBody(serverSrc, 'function seatBotControlled', 'seatBotControlled').includes('!!seat.substituted') &&
  fnBody(serverSrc, 'function seatBotControlled', 'seatBotControlled').includes('!!seat.booted'));
check('the interaction set is exactly act/knock/mine/ready/chat',
  serverSrc.includes("const INTERACTION_TYPES = new Set(['act', 'knock', 'mine', 'ready', 'chat']);") &&
  fnBody(serverSrc, 'function noteInteraction', 'noteInteraction').includes('seat.lastInteract = Date.now();'));
check('an interaction from a substituted player reclaims before dispatch',
  fnBody(serverSrc, 'function noteInteraction', 'noteInteraction').includes('if (seat.substituted && !seat.booted) { reclaimSeat(room, idx); return; }') &&
  serverSrc.includes("if (m.t === 'takeback') { reclaimSeat(room, myIdx); return; }") &&
  serverSrc.includes('if (myIdx >= 0) noteInteraction(room, myIdx, m);'));
check('the idle clock arms only while the game waits on the seat (own turn, or arrange)',
  fnBody(serverSrc, 'function armIdleTimer', 'armIdleTimer').includes("game.phase === 'turn' && game.turn === idx") &&
  fnBody(serverSrc, 'function armIdleTimer', 'armIdleTimer').includes("else if (game.phase === 'arrange')") &&
  fnBody(serverSrc, 'function armIdleTimer', 'armIdleTimer').includes('roomHumanCount(room) < 2'));
check('beginTurn stamps the turn start, clears old idle timers, and arms the new seat',
  fnBody(serverSrc, 'function beginTurn', 'beginTurn').includes('game.turnStartedAt = Date.now();') &&
  fnBody(serverSrc, 'function beginTurn', 'beginTurn').includes('armIdleTimer(game.room, seatIdx);'));
check('startRound arms the arrange clock for every seat',
  fnBody(serverSrc, 'function startRound', 'startRound').includes('armIdleTimer(game.room, i)') &&
  fnBody(serverSrc, 'function startRound', 'startRound').includes('game.phaseStartedAt = Date.now();'));
check('substitution arms the boot clock from the moment it begins',
  fnBody(serverSrc, 'function substituteSeat', 'substituteSeat').includes('seat.substituted = true;') &&
  fnBody(serverSrc, 'function substituteSeat', 'substituteSeat').includes('bootSeat(room, idx);') &&
  fnBody(serverSrc, 'function substituteSeat', 'substituteSeat').includes('}, BOOT_MS);'));
check('substitution in arrange marks the seat ready so the round can start',
  fnBody(serverSrc, 'function substituteSeat', 'substituteSeat').includes("else if (game.phase === 'arrange') { seat.ready = true; maybeFlip(game); }"));
check('boot applies the existing −2 penalty once and locks the seat for good',
  fnBody(serverSrc, 'function bootSeat', 'bootSeat').includes('seat.booted = true;') &&
  fnBody(serverSrc, 'function bootSeat', 'bootSeat').includes('seat.penaltyApplied = true;') &&
  fnBody(serverSrc, 'function bootSeat', 'bootSeat').includes('applyQuitPenalty(seat.acct);') &&
  fnBody(serverSrc, 'function bootSeat', 'bootSeat').includes('acctRoom.delete(seat.acct);') &&
  fnBody(serverSrc, 'function bootSeat', 'bootSeat').includes("t: 'booted'"));
check('end of game respects a boot: no second penalty, no record, no stray boot timer',
  fnBody(serverSrc, 'function endGame', 'endGame').includes('if (s.booted || s.penaltyApplied) return;') &&
  fnBody(serverSrc, 'function endGame', 'endGame').includes('clearAwayTimers(s)'));
check('views suffix a substituted/booted seat name with " (Bot)" via the display-name helper',
  fnBody(serverSrc, 'function seatDisplayName', 'seatDisplayName').includes("(s.substituted || s.booted) ? ' (Bot)' : ''") &&
  fnBody(serverSrc, 'function seatPub', 'seatPub').includes('name: seatDisplayName(room, idx)') &&
  serverSrc.includes('ownerName: room.seats[p.owner] ? seatDisplayName(room, p.owner) : '));
check('both rejoin paths refuse to reseat a booted account',
  (serverSrc.match(/!room\.seats\[idx\]\.booted/g) || []).length === 2);
check('client shows TAKE BACK CONTROL only while my seat is substituted',
  html.includes('id="takebackbar"') && html.includes('id="btnTakeback"') && html.includes('TAKE BACK CONTROL') &&
  html.includes("send({ t: 'takeback' })") &&
  html.includes('mySubSeat.substituted && !mySubSeat.booted'));
check('client handles the booted notice by returning to the menu',
  html.includes("if (m.t === 'booted')") && html.includes('m.bootNotice'));
check('later() drops callbacks while the game is paused',
  fnBody(serverSrc, 'function later', 'later').includes('if (game.paused) return;'));
check('botTakeTurn refuses to run while paused',
  fnBody(serverSrc, 'function botTakeTurn', 'botTakeTurn').includes('if (game.paused) return;'));
check('pauseGame sets the flag and clears every game timer',
  fnBody(serverSrc, 'function pauseGame', 'pauseGame').includes('game.paused = true;') &&
  fnBody(serverSrc, 'function pauseGame', 'pauseGame').includes('clearGameTimers(game);'));
check('resumeGame is a no-op when not paused and re-kicks window/flip/roundEnd drivers',
  fnBody(serverSrc, 'function resumeGame', 'resumeGame').includes('if (!game || !game.paused) return;') &&
  fnBody(serverSrc, 'function resumeGame', 'resumeGame').includes('kickWindow(game);') &&
  fnBody(serverSrc, 'function resumeGame', 'resumeGame').includes('kickFlip(game);') &&
  fnBody(serverSrc, 'function resumeGame', 'resumeGame').includes('advanceRound(game)'));
check('the game view carries the paused flag', serverSrc.includes('paused: !!game.paused,'));
check('handleMsg routes resume before the paused gate',
  serverSrc.includes("if (m.t === 'resume') { resumeGame(game); return; }") &&
  serverSrc.includes('if (game.paused) return; // frozen solid until the solo player taps continue'));
check('disconnect pauses a one-human room and triggers nothing in a multi-human room',
  fnBody(serverSrc, 'function onDisconnect', 'onDisconnect').includes('roomHumanCount(room) === 1') &&
  fnBody(serverSrc, 'function onDisconnect', 'onDisconnect').includes('pauseGame(game);') &&
  !fnBody(serverSrc, 'function onDisconnect', 'onDisconnect').includes('substituteSeat') &&
  !fnBody(serverSrc, 'function onDisconnect', 'onDisconnect').includes('botTakeTurn(game, idx);'));
check('reconnect alone does not reclaim: no reclaim call in either rejoin path',
  !fnBody(serverSrc, 'function joinRoomSeat', 'joinRoomSeat').includes('reclaimSeat') &&
  !serverSrc.includes('endAway(room.seats[idx])'));

/* accountInGame: the real function against a stub account->room map */
{
  const acctRoom = new Map();
  const { accountInGame } = new Function('acctRoom', fnBody(serverSrc, 'function accountInGame', 'accountInGame') + '\nreturn { accountInGame };')(acctRoom);
  check('inGame: account in no room -> false', accountInGame('U1') === false);
  acctRoom.set('U1', { phase: 'lobby', game: null, seats: [{ acct: 'U1' }] });
  check('inGame: lobby-only room -> false', accountInGame('U1') === false);
  acctRoom.set('U1', { phase: 'game', game: { phase: 'turn', ended: false }, seats: [{ acct: 'U1' }] });
  check('inGame: seated in an in-progress game -> true', accountInGame('U1') === true);
  acctRoom.set('U1', { phase: 'game', game: { phase: 'window', ended: false }, seats: [{ acct: 'U1' }] });
  check('inGame: knock window phase still counts as in progress -> true', accountInGame('U1') === true);
  acctRoom.set('U1', { phase: 'game', game: { phase: 'gameEnd', ended: true }, seats: [{ acct: 'U1' }] });
  check('inGame: finished game -> false', accountInGame('U1') === false);
  acctRoom.set('U1', { phase: 'game', game: { phase: 'turn', ended: true }, seats: [{ acct: 'U1' }] });
  check('inGame: ended flag set -> false', accountInGame('U1') === false);
  acctRoom.set('U1', { phase: 'game', game: { phase: 'turn', ended: false }, seats: [{ acct: 'SOMEONE ELSE' }] });
  check('inGame: room mapping without the account seated -> false', accountInGame('U1') === false);
}
/* endGame reconciliation: the real endGame against a stub store.
   A booted seat must see NO second penalty and NO record; a
   substituted-but-not-booted seat that is still away falls back to the
   existing drop rule (−2, no record); a connected player records
   normally. */
{
  const freshStats = () => ({ games: 0, first: 0, second: 0, third: 0, fourth: 0, lifetimePoints: 0, lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0 });
  const boiseMonthKey = () => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Boise', year: 'numeric', month: '2-digit' }).formatToParts(new Date()); return p.find(x => x.type === 'year').value + '-' + p.find(x => x.type === 'month').value; };
  const mkAcct = rank => ({ username: 'U', rank, stats: { single: freshStats(), multi: freshStats() }, monthly: freshStats(), monthKey: boiseMonthKey() });
  const runEnd = (acct, seatFlags) => {
    const store = { accounts: { U: acct } };
    const seat = Object.assign({ acct: 'U', isBot: false, quit: false, booted: false, penaltyApplied: false, substituted: false, connected: true, total: 5, roundScores: [0, 0, 0, 0, 0, 0, 0], jokersUsed: 0 }, seatFlags);
    const game = { mode: 'multi', room: {}, seats: [seat, { acct: null }, { acct: null }, { acct: null }], timers: [] };
    // endGame records through the REAL applyGameStats/ensureMonthly
    // (monthly leaderboard, 2026-12-28): extract and inject them too.
    const newStats = new Function(fnBody(serverSrc, 'function newStats', 'newStats') + '\nreturn newStats;')();
    const currentMonthKey = new Function(fnBody(serverSrc, 'function currentMonthKey', 'currentMonthKey') + '\nreturn currentMonthKey;')();
    const ensureMonthly = new Function('newStats', 'currentMonthKey', fnBody(serverSrc, 'function ensureMonthly', 'ensureMonthly') + '\nreturn ensureMonthly;')(newStats, currentMonthKey);
    const applyGameStats = new Function(fnBody(serverSrc, 'function applyGameStats', 'applyGameStats') + '\nreturn applyGameStats;')();
    const endGame = new Function('store', 'saveStore', 'broadcastRoom', 'clearGameTimers', 'clearAwayTimers', 'placementMap', 'applyGameStats', 'ensureMonthly',
      fnBody(serverSrc, 'function endGame', 'endGame') + '\nreturn endGame;')(
      store, () => {}, () => {}, () => {}, () => {}, () => [1, 2, 3, 4], applyGameStats, ensureMonthly);
    endGame(game);
    return acct;
  };
  let a = runEnd(mkAcct(8), { booted: true, penaltyApplied: true, substituted: true, connected: false });
  check('endGame: booted player (penalty already applied at boot) — rank untouched, no record',
    a.rank === 8 && a.stats.multi.games === 0, 'rank=' + a.rank + ' games=' + a.stats.multi.games);
  a = runEnd(mkAcct(10), { substituted: true, connected: false });
  check('endGame: substituted-but-not-booted and still away — existing drop rule (−2, no record)',
    a.rank === 8 && a.stats.multi.games === 0, 'rank=' + a.rank + ' games=' + a.stats.multi.games);
  a = runEnd(mkAcct(10), { connected: true });
  check('endGame: connected player records normally (1st place = +2, game counted)',
    a.rank === 12 && a.stats.multi.games === 1 && a.stats.multi.first === 1, 'rank=' + a.rank + ' games=' + a.stats.multi.games);
}
check('admin payload carries inGame per user (and nothing extra)',
  serverSrc.includes('inGame: accountInGame(a.username)') &&
  serverSrc.includes('.map(a => ({ username: a.username, screenName: a.screenName, rank: a.rank, inGame: accountInGame(a.username) }))'));
check('client renders the 🎮 IN GAME badge only when inGame is true',
  html.includes("u.inGame ? ' <span class=\"badge\" style=\"background:#1d7a3a;color:#fff;\">🎮 IN GAME</span>' : ''"));

/* ================= 3. Live WebSocket integration ================= */
function httpGet(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
  });
}
async function startServer(env) {
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: Object.assign({}, process.env, env), stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', d => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 100; i++) {
    try { if (await httpGet(env.PORT, '/healthz') === 200) return child; } catch (e) { /* not up yet */ }
    await sleep(100);
  }
  child.kill();
  throw new Error('server on port ' + env.PORT + ' did not start');
}
class Client {
  constructor(port) { this.port = port; this.states = []; this.msgs = []; this.authed = null; }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket('ws://127.0.0.1:' + this.port);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', raw => {
        let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
        this.msgs.push(m);
        if (m.t === 'authed') this.authed = m;
        if (m.t === 'state') this.states.push(m.view);
      });
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  close() { try { this.ws.close(); } catch (e) { /* already gone */ } }
  latest() { return this.states[this.states.length - 1] || null; }
  async waitUntil(fn, timeoutMs, label) {
    const t0 = Date.now();
    for (;;) {
      let v; try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      if (Date.now() - t0 > timeoutMs) throw new Error('timeout waiting for: ' + label);
      await sleep(25);
    }
  }
  waitState(pred, timeoutMs, label) {
    return this.waitUntil(() => { const v = this.latest(); return v && pred(v) ? v : null; }, timeoutMs, label);
  }
}
function fp(view) {
  const g = view && view.game;
  if (!g) return 'nogame';
  return JSON.stringify({
    phase: g.phase, turn: g.turn, stage: g.stage, paused: !!g.paused,
    counts: g.seats.map(s => s.count), deck: g.deckCount,
    top: g.discardTop ? g.discardTop.id : null, win: g.window ? g.window.card.id : null,
  });
}

async function soloTest(port, dataDir) {
  const c1 = new Client(port);
  await c1.connect();
  c1.send({ t: 'createAccount', name: 'Solo' });
  const authed = await c1.waitUntil(() => c1.authed, 5000, 'solo authed');
  const token = authed.token;
  c1.send({ t: 'startSingle' });
  await c1.waitState(v => v.inGame && v.game.phase === 'arrange', 5000, 'solo arrange');
  c1.send({ t: 'ready' });
  await c1.waitState(v => v.inGame && v.game.phase === 'flip', 5000, 'solo flip');
  c1.close(); // swipe away mid-flip: the socket drops
  await sleep(1500); // unpaused, the flip resolves in ~300ms at BERTHA_FAST and bots play on

  const c2 = new Client(port);
  await c2.connect();
  c2.send({ t: 'auth', token });
  const v1 = await c2.waitState(v => v.inGame && v.game.paused === true, 5000, 'paused state on reconnect');
  check('solo: game reports paused:true after the only human drops and reconnects', !!v1);
  const F1 = fp(v1);
  check('solo: the game froze in an early phase (flip/window/opening turns) instead of playing on',
    ['flip', 'window', 'turn'].includes(v1.game.phase), 'phase=' + v1.game.phase);
  c2.close();
  await sleep(1000); // still nobody home: a second reconnect must find the identical frozen state

  const c3 = new Client(port);
  await c3.connect();
  c3.send({ t: 'auth', token });
  const v2 = await c3.waitState(v => v.inGame && v.game.paused === true, 5000, 'still paused on second reconnect');
  check('solo: state is byte-identical after 2.5s away (no bot turn, window, or timer advanced)',
    fp(v2) === F1, 'before=' + F1 + ' after=' + fp(v2));

  c3.send({ t: 'resume' });
  const v3 = await c3.waitState(v => v.inGame && v.game.paused === false, 5000, 'resume clears the paused flag');
  check('solo: resume clears paused and broadcasts the live game', !!v3);
  let advanced = true;
  try {
    await c3.waitUntil(() => { const v = c3.latest(); return v && fp(v) !== F1 && !v.game.paused ? v : null; }, 2500, 'game advances after resume');
  } catch (e) {
    // frozen on the human's own turn: nothing to kick — he just plays
    const v = c3.latest();
    if (v && v.game.phase === 'turn' && v.game.turn === v.you && v.game.stage === 'draw') {
      c3.send({ t: 'act', a: 'draw', source: 'deck' });
      await c3.waitUntil(() => { const w = c3.latest(); return w && fp(w) !== F1 ? w : null; }, 2500, 'human draw after resume');
    } else advanced = false;
  }
  check('solo: the game advances again after resume', advanced);
  const errBefore = c3.msgs.filter(m => m.t === 'error').length;
  c3.send({ t: 'resume' }); // idempotent: not paused anymore
  await sleep(400);
  check('solo: a second resume is a harmless no-op (no error, socket alive)',
    c3.msgs.filter(m => m.t === 'error').length === errBefore && c3.ws.readyState === 1);
  c3.close();
}

async function multiTest(port) {
  const A = new Client(port);
  await A.connect();
  A.send({ t: 'auth', token: 'tok-host-a' });
  await A.waitUntil(() => A.authed, 5000, 'host authed');
  A.send({ t: 'createRoom', public: false });
  const lobbyA = await A.waitState(v => v.phase === 'lobby' && v.code, 5000, 'host lobby');
  const B = new Client(port);
  await B.connect();
  B.send({ t: 'auth', token: 'tok-guest-b' });
  await B.waitUntil(() => B.authed, 5000, 'guest authed');
  B.send({ t: 'joinRoom', code: lobbyA.code });
  await B.waitState(v => v.phase === 'lobby', 5000, 'guest lobby');
  A.send({ t: 'lobby', a: 'addBots' });
  await A.waitState(v => v.lobbySeats && v.lobbySeats.filter(s => !s.empty).length === 4, 5000, 'bots filled');
  A.send({ t: 'lobby', a: 'start' });
  const arr = await A.waitState(v => v.inGame && v.game.phase === 'arrange', 5000, 'multi arrange');
  const bIdx = arr.game.seats.findIndex(s => s.name === 'GuestB');
  // The host must actually play his own turns or the rotation stalls on
  // him long before it ever reaches B: auto-drive A (draw deck, discard
  // the first card) whenever a fresh state says it is his move.
  let lastActedFp = '';
  const aDriver = setInterval(() => {
    const v = A.latest();
    if (!v || !v.inGame || !v.game || v.game.phase !== 'turn' || v.game.turn !== v.you) return;
    const f = fp(v);
    if (f === lastActedFp) return;
    if (v.game.stage === 'draw') { lastActedFp = f; A.send({ t: 'act', a: 'draw', source: 'deck' }); }
    else if (v.game.stage === 'act' && v.game.myHand && v.game.myHand.length) {
      lastActedFp = f; A.send({ t: 'act', a: 'discard', cardId: v.game.myHand[0].id });
    }
  }, 100);
  try { await multiBody(port, A, B, bIdx); } finally { clearInterval(aDriver); }
}

const seatName = (v, i) => v.game.seats[i].name;
const bSub = (A, bIdx) => A.waitUntil(() => { const v = A.latest(); return v && v.game && v.game.seats[bIdx].substituted ? v : null; }, 6000, 'B substituted');
const bTurnNow = (A, bIdx) => A.waitUntil(() => { const v = A.latest(); return v && v.game && v.game.phase === 'turn' && v.game.turn === bIdx ? v : null; }, 30000, "B's turn");
const bTurnDone = (A, bIdx) => A.waitUntil(() => { const v = A.latest(); return v && v.game && (v.game.phase !== 'turn' || v.game.turn !== bIdx) ? v : null; }, 20000, "B's turn ends");

async function multiBody(port, A, B, bIdx) {
  /* ---- ARRANGE: the idle clock runs for every human at once ---- */
  A.send({ t: 'ready' });
  const chatTimer = setInterval(() => A.send({ t: 'chat', text: 'still here' }), 200); // A keeps interacting
  try {
    await sleep(300); // half the 600ms idle window; B has sent nothing at all
    const mid = A.latest();
    check('arrange: silent B is not substituted before the idle window',
      mid.game.seats[bIdx].substituted === false && seatName(mid, bIdx) === 'GuestB');
    check('multi: multiplayer never reports paused', !mid.game.paused);
    const sub = await bSub(A, bIdx);
    check('arrange: at the window B is substituted, suffixed, and marked ready',
      sub.game.seats[bIdx].ready === true && seatName(sub, bIdx) === 'GuestB (Bot)',
      'name=' + seatName(sub, bIdx) + ' ready=' + sub.game.seats[bIdx].ready);
    check('arrange: the interacting host is never substituted', sub.game.seats[sub.you].substituted === false);
    await A.waitState(v => v.inGame && v.game.phase !== 'arrange', 6000, 'round proceeds to the flip');
    check('arrange: the round proceeds once the substituted seat is readied', true);
  } finally { clearInterval(chatTimer); }

  /* ---- reclaim after the arrange substitution ---- */
  B.send({ t: 'takeback' });
  const rec = await A.waitUntil(() => { const v = A.latest(); return v && v.game && !v.game.seats[bIdx].substituted ? v : null; }, 6000, 'takeback reclaim');
  check('reclaim: TAKE BACK CONTROL clears the suffix with no penalty',
    seatName(rec, bIdx) === 'GuestB' && rec.game.seats[bIdx].rank === 10,
    'name=' + seatName(rec, bIdx) + ' rank=' + rec.game.seats[bIdx].rank);

  /* ---- (c) the clock does not run during other players' turns, then
          (a) substitution lands on B's own turn, at the window ---- */
  const marker = A.states.length;
  await bTurnNow(A, bIdx);
  const rotation = A.states.slice(marker);
  check("(c) silent B survives the whole rotation untouched (clock never runs on others' turns)",
    rotation.filter(v => v.game && v.game.phase === 'turn' && v.game.turn !== bIdx)
      .every(v => !v.game.seats[bIdx].substituted));
  await sleep(250); // ~half of B's own idle window (detection lag included)
  check("(a) no substitution before B's idle window lapses", A.latest().game.seats[bIdx].substituted === false);
  const tSub0 = Date.now();
  await bSub(A, bIdx);
  check("(a) substitution lands on B's own turn at the window", A.latest().game.seats[bIdx].substituted === true,
    'name=' + seatName(A.latest(), bIdx));
  await bTurnDone(A, bIdx);
  check('(a) the bot completes the substituted turn and play moves on', true);
  void tSub0;

  /* ---- between turns: reclaim, then (b) the interaction reset ---- */
  B.send({ t: 'takeback' });
  await A.waitUntil(() => { const v = A.latest(); return v && v.game && !v.game.seats[bIdx].substituted ? v : null; }, 6000, 'between-turns reclaim');
  await bTurnNow(A, bIdx);
  const t0 = Date.now();
  await sleep(300);
  B.send({ t: 'chat', text: 'thinking…' }); // interaction at half the window
  await sleep(450); // ~750ms in: past the ORIGINAL 600ms deadline
  check('(b) an interaction at half the window prevents substitution at the original deadline',
    A.latest().game.seats[bIdx].substituted === false);
  await bSub(A, bIdx);
  check('(b) substitution lands after a further full idle window', Date.now() - t0 >= 800,
    'elapsed=' + (Date.now() - t0) + 'ms');

  /* ---- (d) TAKE BACK CONTROL mid-substitution ---- */
  B.send({ t: 'takeback' }); // the bot is driving B's turn right now
  const recD = await B.waitUntil(() => { const v = B.latest(); return v && v.game && !v.game.seats[bIdx].substituted ? v : null; }, 6000, 'mid-turn takeback');
  check('(d) mid-turn takeback clears the suffix, no penalty',
    seatName(recD, bIdx) === 'GuestB' && recD.game.seats[bIdx].rank === 10);
  const frozenCount = recD.game.seats[bIdx].count;
  await sleep(400); // a full bot turn at BERTHA_FAST takes <300ms: stillness proves the steps stopped
  const after = B.latest();
  check('(d) pending bot steps are cancelled (hand untouched until B acts)',
    after.game.phase === 'turn' && after.game.turn === bIdx && after.game.seats[bIdx].count === frozenCount,
    'count=' + after.game.seats[bIdx].count + ' expected=' + frozenCount);
  if (after.game.stage === 'draw') {
    B.send({ t: 'act', a: 'draw', source: 'deck' });
    await B.waitState(v => v.game.stage === 'act', 6000, 'B draws after takeback');
  }
  // discard some card (any refusal just moves to the next candidate)
  for (const c of [...B.latest().game.myHand]) {
    B.send({ t: 'act', a: 'discard', cardId: c.id });
    await sleep(200);
    const v = A.latest();
    if (v.game.phase !== 'turn' || v.game.turn !== bIdx) break;
  }
  await bTurnDone(A, bIdx);
  check("(d) the reclaimed seat finishes its own turn", true);

  /* ---- (e) boot: connected but silent through substitution + BOOT_MS ---- */
  await bTurnNow(A, bIdx);
  const bootMsg = await B.waitUntil(() => B.msgs.find(m => m.t === 'booted') || null, 20000, 'booted notice');
  check('(e) a connected idle player is told and removed at the boot deadline',
    !!bootMsg && /Removed for inactivity/.test(bootMsg.msg || ''), bootMsg ? bootMsg.msg : 'no message');
  const aView = A.latest();
  check('(e) the booted seat stays bot-named for the table, rank down exactly 2',
    seatName(aView, bIdx) === 'GuestB (Bot)' && aView.game.seats[bIdx].rank === 8,
    'name=' + seatName(aView, bIdx) + ' rank=' + aView.game.seats[bIdx].rank);
  const B2 = new Client(port);
  await B2.connect();
  B2.send({ t: 'auth', token: 'tok-guest-b' });
  const ba = await B2.waitUntil(() => B2.authed, 5000, 'booted re-auth');
  check('(e) re-auth after boot: rank 8, no room, no reseat', ba.acct.rank === 8 && ba.inRoom === false,
    'rank=' + ba.acct.rank + ' inRoom=' + ba.inRoom);
  await sleep(500);
  check('(e) no game state is ever sent to the booted account', !B2.latest() || !B2.latest().inGame);
  B2.close();
  A.close(); B.close();
}

async function adminTest(port, dataDir) {
  // first boot: create the account that will become admin on the second boot
  const s1 = await startServer({ PORT: port, DATA_DIR: dataDir, BERTHA_FAST: '1', BERTHA_IDLE_MS: '600' });
  let username, token;
  try {
    const X = new Client(port);
    await X.connect();
    X.send({ t: 'createAccount', name: 'Boss' });
    const a = await X.waitUntil(() => X.authed, 5000, 'admin-to-be authed');
    username = a.acct.username; token = a.token;
    X.close();
    await sleep(700); // the store save is debounced ~250ms: let it land before the kill
  } finally {
    s1.kill();
    // wait until the port is really free so the second boot can bind it
    for (let i = 0; i < 50; i++) { try { await httpGet(port, '/healthz'); await sleep(100); } catch (e) { break; } }
  }
  const s2 = await startServer({ PORT: port, DATA_DIR: dataDir, BERTHA_FAST: '1', BERTHA_IDLE_MS: '600', ADMIN_USERNAME: username });
  try {
    const X = new Client(port);
    await X.connect();
    X.send({ t: 'auth', token });
    const a = await X.waitUntil(() => X.authed, 5000, 'admin authed');
    check('admin: test account is recognized as admin on second boot', a.acct.isAdmin === true);
    const askUsers = async () => {
      const before = X.msgs.filter(m => m.t === 'adminUsers').length;
      X.send({ t: 'adminUsers' });
      const r = await X.waitUntil(() => { const all = X.msgs.filter(m => m.t === 'adminUsers'); return all.length > before ? all[all.length - 1] : null; }, 5000, 'adminUsers reply');
      return r.users;
    };
    let users = await askUsers();
    check('admin payload: account in no room reports inGame:false', users.find(u => u.username === username).inGame === false);
    check('admin payload: users carry exactly username/screenName/rank/inGame',
      users.every(u => Object.keys(u).sort().join(',') === 'inGame,rank,screenName,username'),
      'keys=' + (users[0] ? Object.keys(users[0]).sort().join(',') : 'none'));
    X.send({ t: 'startSingle' });
    await X.waitState(v => v.inGame, 5000, 'admin in a solo game');
    users = await askUsers();
    check('admin payload: account seated in an in-progress game reports inGame:true', users.find(u => u.username === username).inGame === true);
    const Y = new Client(port);
    await Y.connect();
    Y.send({ t: 'createAccount', name: 'LobbyLarry' });
    const ya = await Y.waitUntil(() => Y.authed, 5000, 'second account authed');
    Y.send({ t: 'createRoom', public: false });
    await Y.waitState(v => v.phase === 'lobby', 5000, 'second account in a lobby');
    users = await askUsers();
    check('admin payload: lobby-only account reports inGame:false', users.find(u => u.username === ya.acct.username).inGame === false);
    check('admin payload: the in-game account still reports inGame:true alongside', users.find(u => u.username === username).inGame === true);
    X.close(); Y.close();
  } finally { s2.kill(); await sleep(300); }
}

(async () => {
  const watchdog = setTimeout(() => { console.error('FAIL: watchdog timeout'); process.exit(1); }, 150000);
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-pause-'));
  let serverA = null;
  try {
    // seed two rank-10 accounts so the boot penalty (−2) is observable
    // above the rank floor: HostA / GuestB, auth'd by fixed tokens
    const statsSeed = () => ({ games: 0, first: 0, second: 0, third: 0, fourth: 0, lifetimePoints: 0, lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0 });
    const seedAcct = (username, token, screenName) => ({ username, token, screenName, rank: 10, createdAt: Date.now(), stats: { single: statsSeed(), multi: statsSeed() } });
    const dirA = path.join(tmpBase, 'a');
    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'store.json'), JSON.stringify({
      accounts: { HOSTAAAA: seedAcct('HOSTAAAA', 'tok-host-a', 'HostA'), GUESTBBB: seedAcct('GUESTBBB', 'tok-guest-b', 'GuestB') },
      tokens: { 'tok-host-a': 'HOSTAAAA', 'tok-guest-b': 'GUESTBBB' },
      transferCodes: {},
    }));
    serverA = await startServer({ PORT: 34611, DATA_DIR: dirA, BERTHA_FAST: '1', BERTHA_IDLE_MS: '600', BERTHA_BOOT_MS: '1500' });
    await soloTest(34611, path.join(tmpBase, 'a'));
    await multiTest(34611);
    serverA.kill(); serverA = null;
    await sleep(300);
    await adminTest(34612, path.join(tmpBase, 'b'));
  } catch (e) {
    check('integration run completed without harness errors', false, e.message);
  } finally {
    if (serverA) serverA.kill();
    clearTimeout(watchdog);
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})();
