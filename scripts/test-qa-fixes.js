#!/usr/bin/env node
/* Regression checks for the three pre-launch QA fixes, against real
   servers over WebSocket:
   B1. A discard sent during the DRAW stage is refused (doDiscard now
       carries the same stage gate as its sibling actions) — hand,
       turn and state are untouched; a normal act-stage discard still
       works.
   B2. When an account re-authenticates on a second socket, the FIRST
       socket loses control of the seat: it is notified, detached, and
       its sort AND discard are refused, while the new socket acts
       normally — and the old socket closing does not disturb the seat.
   B3. Store durability: (a) saveStore writes atomically (temp file +
       fsync + rename — no .tmp left behind, store always parses);
       (b) booting against a hand-corrupted store.json quarantines the
       garbage under store.json.corrupt-<timestamp> (bytes intact),
       logs a loud CORRUPT STORE error, and starts fresh; (c) a normal
       save/load round-trip across a restart restores the account
       exactly.
   Run: node scripts/test-qa-fixes.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));

const ROOT = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function startServer(port, dir) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, BERTHA_FAST: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const ready = new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server did not start; log: ' + log.slice(-400))), 10000);
    child.stdout.on('data', d => { if (String(d).includes('listening')) { clearTimeout(to); resolve(); } });
  });
  return { child, ready, log: () => log };
}

class Client {
  constructor(port) {
    this.ws = new WebSocket('ws://127.0.0.1:' + port);
    this.msgs = [];
    this.openP = new Promise(res => this.ws.on('open', res));
    this.ws.on('message', raw => { this.msgs.push(JSON.parse(raw)); });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  close() { try { this.ws.close(); } catch (e) {} }
  authed() { for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === 'authed') return this.msgs[i]; return null; }
  view() { for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === 'state') return this.msgs[i].view; return null; }
  async waitFor(fn, desc, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 15000)) {
      const v = fn();
      if (v) return v;
      await sleep(50);
    }
    throw new Error('timeout waiting for ' + desc + '; last msgs: ' + JSON.stringify(this.msgs.slice(-2)).slice(0, 700));
  }
  waitView(pred, desc, timeoutMs) {
    return this.waitFor(() => { const v = this.view(); return v && pred(v) ? v : null; }, desc, timeoutMs);
  }
  /* first message of type `t` at index >= `after` matching pred */
  waitMsgAfter(after, t, pred, desc, timeoutMs) {
    return this.waitFor(() => {
      for (let i = after; i < this.msgs.length; i++) {
        const m = this.msgs[i];
        if (m.t === t && (!pred || pred(m))) return m;
      }
      return null;
    }, desc, timeoutMs);
  }
}

/* ================= B3: corrupt store quarantine + round-trip ================= */
async function testB3() {
  console.log('\n--- B3: store durability ---');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-qafix-b3-'));
  const PORT = 8981;
  const GARBAGE = 'garbage{{{not json';
  fs.writeFileSync(path.join(dir, 'store.json'), GARBAGE);
  let srv = startServer(PORT, dir);
  try {
    await srv.ready;
    const files = fs.readdirSync(dir);
    const quarantined = files.filter(f => /^store\.json\.corrupt-/.test(f));
    check('B3: corrupt store is quarantined under store.json.corrupt-<timestamp>', quarantined.length === 1, files.join(','));
    check('B3: quarantined file holds the original garbage byte-for-byte',
      quarantined.length === 1 && fs.readFileSync(path.join(dir, quarantined[0]), 'utf8') === GARBAGE);
    check('B3: the corruption is logged loudly', srv.log().includes('CORRUPT STORE'), srv.log().slice(-300));

    const cl = new Client(PORT);
    await cl.openP;
    cl.send({ t: 'createAccount', name: 'Durable' });
    const a0 = await cl.waitFor(() => cl.authed(), 'authed on the fresh store');
    check('B3: server runs on a fresh store after quarantine (account creation works)', !!a0.acct && a0.acct.screenName === 'Durable');
    const token = a0.token, username = a0.acct.username;
    await sleep(700); // the store persists on a 250ms debounce
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8'));
    check('B3: the new store.json parses and holds the new account', !!(disk.accounts && disk.accounts[username]));
    check('B3: atomic write leaves no .tmp file behind', !fs.existsSync(path.join(dir, 'store.json.tmp')));
    cl.close();
    srv.child.kill();
    await sleep(600);

    /* round-trip: a normal save/load restores the account exactly */
    srv = startServer(PORT, dir);
    await srv.ready;
    const cl2 = new Client(PORT);
    await cl2.openP;
    cl2.send({ t: 'auth', token });
    const a1 = await cl2.waitFor(() => cl2.authed(), 'authed after restart');
    check('B3: save/load round-trip restores the account exactly',
      a1.acct.username === a0.acct.username && a1.acct.screenName === a0.acct.screenName &&
      a1.acct.rank === a0.acct.rank && JSON.stringify(a1.acct.stats) === JSON.stringify(a0.acct.stats),
      'before=' + JSON.stringify(a0.acct) + ' after=' + JSON.stringify(a1.acct));
    cl2.close();
  } finally {
    try { srv.child.kill(); } catch (e) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ================= B1 + B2: in-game protocol fixes ================= */
async function testB1B2() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-qafix-b1b2-'));
  const PORT = 8982;
  const srv = startServer(PORT, dir);
  try {
    await srv.ready;
    const c1 = new Client(PORT);
    await c1.openP;
    c1.send({ t: 'createAccount', name: 'FixTester' });
    const a0 = await c1.waitFor(() => c1.authed(), 'c1 authed');
    const token = a0.token;
    c1.send({ t: 'startSingle' });
    await c1.waitView(v => v.inGame && v.game && v.game.phase === 'arrange', 'arrange phase');
    c1.send({ t: 'ready' });

    /* ---- B1: draw-stage discard is refused, state untouched ---- */
    console.log('\n--- B1: draw-stage discard ---');
    const drawView = await c1.waitView(
      v => v.game && v.game.phase === 'turn' && v.game.turn === v.you && v.game.stage === 'draw',
      'my draw stage', 45000);
    const handBefore = drawView.game.myHand.map(c => c.id);
    check('B1: staged at my draw stage with 11 cards', handBefore.length === 11, 'hand=' + handBefore.length);
    const mark = c1.msgs.length;
    c1.send({ t: 'act', a: 'discard', cardId: handBefore[0] });
    const err = await c1.waitMsgAfter(mark, 'error', m => /cannot discard/i.test(m.msg || ''), 'draw-stage discard refusal');
    check('B1: draw-stage discard is refused', !!err, err && err.msg);
    const after = c1.view();
    check('B1: refusal left hand, turn and stage untouched',
      JSON.stringify(after.game.myHand.map(c => c.id)) === JSON.stringify(handBefore) &&
      after.game.stage === 'draw' && after.game.turn === after.you && after.game.phase === 'turn',
      'stage=' + after.game.stage + ' hand=' + after.game.myHand.length);

    /* a normal act-stage discard still works */
    c1.send({ t: 'act', a: 'draw', source: 'deck' });
    const actView = await c1.waitView(
      v => v.game && v.game.stage === 'act' && v.game.myHand.length === 12, 'act stage after drawing', 15000);
    const drawnId = actView.game.myHand[actView.game.myHand.length - 1].id;
    c1.send({ t: 'act', a: 'discard', cardId: drawnId });
    const landed = await c1.waitView(
      v => v.game && v.game.discardTop && v.game.discardTop.id === drawnId && v.game.myHand.length === 11,
      'act-stage discard lands', 15000);
    check('B1: a normal act-stage discard still works', !!landed);

    /* ---- B2: a second socket revokes the first ---- */
    console.log('\n--- B2: stale socket revocation ---');
    const baseView = await c1.waitView(v => v.inGame && !!v.game, 'in-game view before re-auth');
    const orderBefore = baseView.game.myHand.map(c => c.id);
    const c1Mark = c1.msgs.length;
    const c2 = new Client(PORT);
    await c2.openP;
    c2.send({ t: 'auth', token });
    const a2 = await c2.waitFor(() => c2.authed(), 'c2 authed with the same token');
    check('B2: second socket authenticates with the same account', a2.acct.username === a0.acct.username);
    await c2.waitView(v => v.inGame && !!v.game, 'c2 rejoins the game');
    const notice = await c1.waitMsgAfter(c1Mark, 'notice', m => /moved to another device/i.test(m.msg || ''), 'session-moved notice on socket 1', 10000)
      .catch(() => null);
    check('B2: the old socket is told its session moved', !!notice, notice && notice.msg);

    /* socket 1: sort refused, hand on socket 2 unchanged */
    const reversed = orderBefore.slice().reverse();
    let m1 = c1.msgs.length;
    c1.send({ t: 'act', a: 'sort', order: reversed });
    const sortErr = await c1.waitMsgAfter(m1, 'error', m => /moved to another device/i.test(m.msg || ''), 'stale sort refusal');
    check('B2: stale socket sort is refused', !!sortErr, sortErr && sortErr.msg);
    check('B2: the refused sort changed nothing on the live socket',
      JSON.stringify(c2.view().game.myHand.map(c => c.id)) === JSON.stringify(orderBefore));

    /* socket 1: discard refused */
    m1 = c1.msgs.length;
    c1.send({ t: 'act', a: 'discard', cardId: orderBefore[0] });
    const discErr = await c1.waitMsgAfter(m1, 'error', m => /moved to another device/i.test(m.msg || ''), 'stale discard refusal');
    check('B2: stale socket discard is refused', !!discErr, discErr && discErr.msg);
    check('B2: the refused discard changed nothing on the live socket',
      JSON.stringify(c2.view().game.myHand.map(c => c.id)) === JSON.stringify(orderBefore));

    /* socket 2: full control */
    const m2 = c2.msgs.length;
    c2.send({ t: 'act', a: 'sort', order: reversed });
    const sorted = await c2.waitMsgAfter(m2, 'state',
      m => m.view && m.view.game && JSON.stringify(m.view.game.myHand.map(c => c.id)) === JSON.stringify(reversed),
      'live socket sort applies', 10000);
    check('B2: the new socket acts normally (sort applies)', !!sorted);

    /* socket 1 closing must not disturb the seat socket 2 owns */
    c1.close();
    await sleep(500);
    const m3 = c2.msgs.length;
    c2.send({ t: 'act', a: 'sort', order: orderBefore });
    const restored = await c2.waitMsgAfter(m3, 'state',
      m => m.view && m.view.game && JSON.stringify(m.view.game.myHand.map(c => c.id)) === JSON.stringify(orderBefore),
      'sort after old socket closed', 10000);
    check('B2: old socket closing leaves the seat under the new socket\u2019s control', !!restored);
    c2.close();
  } finally {
    try { srv.child.kill(); } catch (e) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

(async () => {
  await testB3();
  await testB1B2();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(err => { console.error('test-qa-fixes crashed:', err); process.exit(1); });
