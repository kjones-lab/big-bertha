#!/usr/bin/env node
/* Automated checks for LOBBY PERSISTENCE (Item 1) and the ADMIN RANK
   EDITOR (Item 7), against a real spawned server over WebSocket:
   - a lobby seat survives a socket disconnect (host AND guest): the
     seat stays reserved, the account->room mapping persists, and
     reconnecting reseats the player into the same lobby with the same
     code and host status. (The bug: the host backgrounded the app from
     the lobby to text an invite and came back booted.)
   - explicit Leave from the lobby still frees the seat immediately,
     and a room whose humans have ALL been gone past the lobby reap
     window (30 min in production; shortened here via env) is cleaned up.
   - adminSetRank: admin-only, integer 0-100, persists, returns the
     refreshed users list; non-admins and bad values are refused.
   Run: node scripts/test-lobby.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));

const root = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* ---- source assertions (Item 1 mechanism + Item 7 gate) ---- */
check('lobby reap window constant (env BERTHA_LOBBY_REAP_MS, default 30 min)',
  serverSrc.includes('const LOBBY_REAP_MS = Math.max(0, Number(process.env.BERTHA_LOBBY_REAP_MS) || 30 * 60 * 1000);'));
check('disconnect in the lobby KEEPS the seat (no removeSeatFromLobby on socket close)',
  serverSrc.includes('// LOBBY seats survive the socket: the seat stays reserved for its') &&
  serverSrc.includes('seat.disconnectedAt = Date.now();'));
check('explicit lobby leave still removes the seat immediately',
  serverSrc.includes('removeSeatFromLobby(room, idx);') &&
  serverSrc.includes("if (m.t === 'leaveRoom')"));
check('reap only arms when every human seat is disconnected',
  serverSrc.includes('function lobbyAllHumansAway(room)') && serverSrc.includes('function refreshLobbyReap(room)'));
check('adminSetRank is gated by the same isAdmin check as the users list',
  serverSrc.includes("if (m.t === 'adminSetRank')") &&
  serverSrc.includes('Rank must be a whole number from 0 to 100.'));
check('adminDeleteUser is gated by the same isAdmin check and refuses self-deletion',
  serverSrc.includes("if (m.t === 'adminDeleteUser')") &&
  serverSrc.includes('You cannot delete your own admin account.'));
check('abandoned paused games are reaped (the stuck IN GAME fix)',
  serverSrc.includes('function reapAbandonedGames()') && serverSrc.includes('BERTHA_GAME_REAP_MS') &&
  serverSrc.includes('game.pausedAt = Date.now()'));

/* ---- harness ---- */
const PORT = 9350 + Math.floor(Math.random() * 400);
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
    this.closed = false;
    this.ws.on('message', d => {
      let m; try { m = JSON.parse(d); } catch (e) { return; }
      this.msgs.push(m);
      this.waiters = this.waiters.filter(w => !w(m));
    });
    this.ws.on('close', () => { this.closed = true; });
  }
  open() { return new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); }); }
  send(o) { this.ws.send(JSON.stringify(o)); }
  waitFor(pred, ms, label) {
    const hit = this.msgs.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((res, rej) => {
      const to = setTimeout(() => rej(new Error('timeout: ' + label)), ms || 7000);
      this.waiters.push(m => { if (pred(m)) { clearTimeout(to); res(m); return true; } return false; });
    });
  }
  waitView(pred, ms, label) {
    return this.waitFor(m => m.t === 'state' && m.view && pred(m.view), ms, label);
  }
  async freshView(pred, ms, label) {
    // like waitView but only accepts a state received from now on
    const mark = this.msgs.length;
    return this.waitFor(m => this.msgs.indexOf(m) >= mark && m.t === 'state' && m.view && pred(m.view), ms, label);
  }
  close() { try { this.ws.close(); } catch (e) {} }
}
const emptyStats = () => ({ games: 0, wins: 0, seconds: 0, thirds: 0, fourths: 0, points: 0, lowGame: null, highGame: null, highRound: 0, jokersUsed: 0 });

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-lobby-'));
  const adminName = 'ADMINU' + crypto.randomBytes(2).toString('hex').toUpperCase();
  const adminToken = 'tok-' + crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(path.join(dataDir, 'store.json'), JSON.stringify({
    accounts: {
      [adminName]: { username: adminName, screenName: 'BossMan', token: adminToken, rank: 7,
        stats: { sp: emptyStats(), mp: emptyStats() }, createdAt: Date.now() },
    },
    tokens: { [adminToken]: adminName },
  }));
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, ADMIN_USERNAME: adminName, BERTHA_LOBBY_REAP_MS: '1500', BERTHA_GAME_REAP_MS: '1500', BERTHA_GAME_REAP_CHECK_MS: '1000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d; });
  child.stderr.on('data', d => { serverLog += d; });
  try {
    check('server boots', await waitHttp(PORT, 40), serverLog.slice(-200));

    /* ===== Item 1: host disconnect/reconnect in the lobby ===== */
    const host = new Client(PORT); await host.open();
    host.send({ t: 'createAccount', name: 'Hosty' });
    const hostAuth = await host.waitFor(m => m.t === 'authed', 7000, 'host authed');
    const hostToken = hostAuth.token, hostUser = hostAuth.acct.username;
    host.send({ t: 'createRoom' });
    const created = await host.waitView(v => v.phase === 'lobby' && !!v.code, 7000, 'room created');
    const code = created.view.code;
    check('host creates a private room and is its host', created.view.hostSeat === 0 && created.view.you === 0, 'code=' + code);

    host.close(); // backgrounding the app: the socket drops
    await sleep(400);
    const host2 = new Client(PORT); await host2.open();
    host2.send({ t: 'auth', token: hostToken });
    const reAuth = await host2.waitFor(m => m.t === 'authed', 7000, 'host re-authed');
    check('reconnect: account still mapped to the room', reAuth.inRoom === true);
    const reLobby = await host2.waitView(v => v.phase === 'lobby', 7000, 'host back in lobby');
    check('reconnect: same room code, still host, lobby view restored',
      reLobby.view.code === code && reLobby.view.hostSeat === 0 && reLobby.view.you === 0 &&
      reLobby.view.lobbySeats.some(s => s.name === 'Hosty'),
      'code=' + reLobby.view.code + ' hostSeat=' + reLobby.view.hostSeat);

    /* ===== Item 1: guest disconnect/reconnect ===== */
    const guest = new Client(PORT); await guest.open();
    guest.send({ t: 'createAccount', name: 'Guesty' });
    const guestAuth = await guest.waitFor(m => m.t === 'authed', 7000, 'guest authed');
    const guestToken = guestAuth.token, guestUser = guestAuth.acct.username;
    guest.send({ t: 'joinRoom', code });
    const joined = await guest.waitView(v => v.phase === 'lobby' && v.you === 1, 7000, 'guest seated');
    const humans = v => v.lobbySeats.filter(s => s.name).length;
    check('guest joins at seat 1', joined.view.lobbySeats[1].name === 'Guesty' && humans(joined.view) === 2,
      'seats=' + joined.view.lobbySeats.map(s => s.name || '·').join(','));
    guest.close();
    await sleep(400);
    const guest2 = new Client(PORT); await guest2.open();
    guest2.send({ t: 'auth', token: guestToken });
    const gRe = await guest2.waitView(v => v.phase === 'lobby', 7000, 'guest back in lobby');
    check('guest reconnect: still seated in the same room', gRe.view.code === code && gRe.view.you === 1 &&
      gRe.view.lobbySeats[1].name === 'Guesty' && humans(gRe.view) === 2, 'you=' + gRe.view.you);
    // the host's latest state (refreshed by the disconnect broadcast)
    // still lists both seats — the guest's seat was never freed
    const hostStates = host2.msgs.filter(m => m.t === 'state' && m.view && m.view.phase === 'lobby');
    const hostSees = hostStates[hostStates.length - 1];
    check('host view still shows both reserved seats', !!hostSees && humans(hostSees.view) === 2 &&
      hostSees.view.lobbySeats.filter(s => s.name).map(s => s.name).join(',') === 'Hosty,Guesty',
      hostSees ? hostSees.view.lobbySeats.map(s => s.name || '·').join(',') : 'no lobby state');

    /* ===== Item 1: explicit leave frees the seat immediately ===== */
    guest2.send({ t: 'leaveRoom' });
    const hostAfter = await host2.freshView(v => v.phase === 'lobby' && humans(v) === 1, 7000, 'guest seat freed');
    check('explicit guest leave frees the seat at once', hostAfter.view.lobbySeats[0].name === 'Hosty');
    const guestOut = await guest2.waitFor(m => m.t === 'authed' || (m.t === 'state' && m.view && !m.view.code), 7000, 'guest out');
    check('the leaver is back at the menu', !!guestOut);

    // guest rejoins, then the HOST leaves explicitly: guest inherits host
    guest2.send({ t: 'joinRoom', code });
    await guest2.waitView(v => v.phase === 'lobby' && v.you === 1, 7000, 'guest reseated');
    host2.send({ t: 'leaveRoom' });
    const guestHost = await guest2.freshView(v => v.phase === 'lobby' && humans(v) === 1, 7000, 'guest alone');
    check('explicit host leave: remaining guest becomes host of the reserved room',
      guestHost.view.hostSeat === guestHost.view.you && guestHost.view.lobbySeats[0].name === 'Guesty',
      'hostSeat=' + guestHost.view.hostSeat + ' you=' + guestHost.view.you);

    /* ===== Item 1: the reap window cleans up a fully-abandoned lobby ===== */
    guest2.close(); // last human disconnects; reap fires after 1500ms
    await sleep(2300);
    const late = new Client(PORT); await late.open();
    late.send({ t: 'createAccount', name: 'Latey' });
    await late.waitFor(m => m.t === 'authed', 7000, 'late authed');
    late.send({ t: 'joinRoom', code });
    const noRoom = await late.waitFor(m => m.t === 'error', 7000, 'room gone');
    check('after every human has been gone past the reap window, the room is cleaned up',
      /not found/i.test(noRoom.msg || ''), noRoom.msg);

    /* ===== Item 7: admin rank editor ===== */
    const admin = new Client(PORT); await admin.open();
    admin.send({ t: 'auth', token: adminToken });
    await admin.waitFor(m => m.t === 'authed', 7000, 'admin authed');
    admin.send({ t: 'adminUsers' });
    const list = await admin.waitFor(m => m.t === 'adminUsers', 7000, 'users list');
    check('admin users list loads (includes the test accounts)',
      list.users.some(u => u.username === hostUser) && list.users.some(u => u.username === guestUser),
      list.users.map(u => u.username).join(','));
    admin.send({ t: 'adminSetRank', username: hostUser, rank: 42 });
    const updated = await admin.waitFor(m => m.t === 'adminUsers' && m.users.some(u => u.username === hostUser && u.rank === 42), 7000, 'rank updated');
    check('admin sets a rank and gets the refreshed list back', !!updated);
    const hostFresh = new Client(PORT); await hostFresh.open();
    hostFresh.send({ t: 'auth', token: hostToken });
    const hostReAuth = await hostFresh.waitFor(m => m.t === 'authed', 7000, 'host re-auth after rank set');
    check('the new rank persists on the account', hostReAuth.acct.rank === 42, 'rank=' + hostReAuth.acct.rank);
    hostFresh.send({ t: 'adminSetRank', username: guestUser, rank: 5 });
    const refused = await hostFresh.waitFor(m => m.t === 'error', 7000, 'non-admin refused');
    check('a non-admin rank edit is refused', refused.msg === 'Admin only.', refused.msg);
    for (const bad of [101, -1, 2.5]) {
      const before = admin.msgs.length;
      admin.send({ t: 'adminSetRank', username: hostUser, rank: bad });
      const err = await admin.waitFor(m => m.t === 'error' && admin.msgs.indexOf(m) >= before, 7000, 'bad rank ' + bad);
      check('rank ' + bad + ' is refused', /whole number from 0 to 100/.test(err.msg || ''), err.msg);
    }
    const listMark = admin.msgs.length;
    admin.send({ t: 'adminUsers' });
    const finalList = await admin.waitFor(m => m.t === 'adminUsers' && admin.msgs.indexOf(m) >= listMark && m.users.some(u => u.username === hostUser), 7000, 'final list');
    check('refused edits changed nothing (rank still 42)',
      finalList.users.find(u => u.username === hostUser).rank === 42);

    /* ===== Item 8: admin account deletion ===== */
    const doomed = new Client(PORT); await doomed.open();
    doomed.send({ t: 'createAccount', name: 'Doomed' });
    const doomedAuth = await doomed.waitFor(m => m.t === 'authed', 7000, 'doomed authed');
    const doomedUser = doomedAuth.acct.username;
    const hfMark = hostFresh.msgs.length;
    hostFresh.send({ t: 'adminDeleteUser', username: doomedUser });
    const delRefused = await hostFresh.waitFor(m => m.t === 'error' && hostFresh.msgs.indexOf(m) >= hfMark, 7000, 'non-admin delete refused');
    check('a non-admin account deletion is refused', delRefused.msg === 'Admin only.', delRefused.msg);
    admin.send({ t: 'adminDeleteUser', username: adminName });
    const selfRefused = await admin.waitFor(m => m.t === 'error' && /cannot delete your own/.test(m.msg || ''), 7000, 'self delete refused');
    check('the admin cannot delete their own account', !!selfRefused, selfRefused.msg);
    const delMark = admin.msgs.length;
    admin.send({ t: 'adminDeleteUser', username: doomedUser });
    const afterDel = await admin.waitFor(m => m.t === 'adminUsers' && admin.msgs.indexOf(m) >= delMark && !m.users.some(u => u.username === doomedUser), 7000, 'doomed deleted');
    check('admin deletes an account and it leaves the users list', !!afterDel);
    await sleep(300);
    check('the deleted account is told and disconnected',
      doomed.msgs.some(m => m.t === 'notice' && /deleted by the admin/.test(m.msg || '')) && doomed.closed,
      'closed=' + doomed.closed);
    admin.send({ t: 'adminDeleteUser', username: doomedUser });
    const goneRefused = await admin.waitFor(m => m.t === 'error' && m.msg === 'No such account.', 7000, 're-delete refused');
    check('deleting a missing account is refused', !!goneRefused, goneRefused.msg);
    doomed.close();

    /* ===== Item 9: an abandoned paused solo game is reaped ===== */
    const zombie = new Client(PORT); await zombie.open();
    zombie.send({ t: 'createAccount', name: 'Zombie' });
    const zombieAuth = await zombie.waitFor(m => m.t === 'authed', 7000, 'zombie authed');
    const zombieUser = zombieAuth.acct.username;
    zombie.send({ t: 'startSingle' });
    await zombie.waitView(v => v.phase === 'game', 7000, 'zombie solo game started');
    zombie.close(); // app closed mid-game: the solo game pauses and is abandoned
    let reaped = false;
    for (let i = 0; i < 14 && !reaped; i++) {
      await sleep(700);
      const mark = admin.msgs.length;
      admin.send({ t: 'adminUsers' });
      const l = await admin.waitFor(m => m.t === 'adminUsers' && admin.msgs.indexOf(m) >= mark, 7000, 'zombie watch list');
      const row = l.users.find(u => u.username === zombieUser);
      if (row && !row.inGame) reaped = true;
    }
    check('a paused solo game abandoned past the reap window stops showing IN GAME', reaped);
    zombie.close();
    host.close(); guest.close(); host2.close(); guest2.close(); late.close(); admin.close(); hostFresh.close();
  } catch (e) {
    check('run completed (' + e.message + ')', false, serverLog.slice(-300));
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})();
