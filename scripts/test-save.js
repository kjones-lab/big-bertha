#!/usr/bin/env node
/* Automated checks for SAVE & RESUME (Item 3, single player only),
   against a real server over WebSocket:
   1. play a couple of turns of a solo game, SAVE & LEAVE -> the authed
      payload carries the saved-game summary and no live room; the save
      is in the durable store on disk (DATA_DIR/store.json);
   2. while the save exists, starting ANY new game (single player and
      multiplayer create alike) is refused with the saved-game notice;
   3. RESUME -> the rebuilt game matches the pre-save fingerprint
      exactly (round, totals, seat names, the human's exact hand card
      ids, deck count, board piles incl. joker as/moves state);
   4. save again, ABANDON -> rank drops by exactly 2 (floor 0), the
      save is gone, and a new game can start;
   5. the save survives a full server restart (kill + respawn on the
      same DATA_DIR) and can still be resumed;
   6. a save attempt inside a MULTIPLAYER game is refused and the game
      carries on.
   Run: node scripts/test-save.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));

const ROOT = path.join(__dirname, '..');
const SAVE_BLOCK = 'You have a saved game waiting';

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function freshStats() { return { played: 0, first: 0, second: 0, third: 0, fourth: 0, points: 0, lowest: null, highest: null, worstRound: 0, jokers: 0 }; }
function seedStore(dir) {
  const seed = {
    accounts: {
      SEEDUSER: { username: 'SEEDUSER', token: 'seedtoken', screenName: 'Saver', rank: 10, createdAt: Date.now(), stats: { single: freshStats(), multi: freshStats() } },
    },
    tokens: { seedtoken: 'SEEDUSER' },
    transferCodes: {},
  };
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify(seed));
}

function startServer(port, dir) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, BERTHA_FAST: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', d => process.stderr.write('[server] ' + d));
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('server did not start')), 10000);
    child.stdout.on('data', d => { if (String(d).includes('listening')) { clearTimeout(to); resolve(child); } });
  });
}

class Client {
  constructor(port) {
    this.ws = new WebSocket('ws://127.0.0.1:' + port);
    this.msgs = [];
    this.errors = [];
    this.leftRoom = [];
    this.openP = new Promise(res => this.ws.on('open', res));
    this.ws.on('message', raw => {
      const m = JSON.parse(raw);
      if (m.t === 'error') this.errors.push(m.msg);
      if (m.t === 'leftRoom') this.leftRoom.push(m);
      this.msgs.push(m);
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  authed() { for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === 'authed') return this.msgs[i]; return null; }
  view() { for (let i = this.msgs.length - 1; i >= 0; i--) if (this.msgs[i].t === 'state') return this.msgs[i].view; return null; }
  async waitFor(fn, desc, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 30000)) {
      const v = fn();
      if (v) return v;
      await sleep(60);
    }
    throw new Error('timeout waiting for ' + desc + '; last msgs: ' + JSON.stringify(this.msgs.slice(-2)).slice(0, 900));
  }
  waitView(pred, desc, timeoutMs) {
    return this.waitFor(() => { const v = this.view(); return v && pred(v) ? v : null; }, desc, timeoutMs);
  }
  /* a state message received AFTER message index `after` */
  waitFreshView(after, pred, desc, timeoutMs) {
    return this.waitFor(() => {
      for (let i = after; i < this.msgs.length; i++) {
        const m = this.msgs[i];
        if (m.t === 'state' && m.view && pred(m.view)) return m.view;
      }
      return null;
    }, desc, timeoutMs);
  }
  async waitError(substr, desc, timeoutMs) {
    const t0 = Date.now();
    const seen = this.errors.length;
    while (Date.now() - t0 < (timeoutMs || 10000)) {
      const hit = this.errors.slice(seen).find(e => e.includes(substr));
      if (hit) return hit;
      await sleep(50);
    }
    throw new Error('timeout waiting for error "' + substr + '" (' + desc + ')');
  }
}

function fingerprint(view) {
  const g = view.game;
  return {
    round: g.round,
    dealer: g.dealer,
    turn: g.turn,
    stage: g.stage,
    totals: g.seats.map(s => s.total),
    names: g.seats.map(s => s.name),
    myHandIds: (g.myHand || []).map(c => c.id),
    deckCount: g.deckCount,
    piles: g.piles.map(p => ({
      owner: p.owner, type: p.type, rank: p.rank || null, suit: p.suit || null,
      entries: p.entries.map(e => [e.rank, e.suit, e.joker, e.as, e.moves]),
    })),
  };
}
const sameFp = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function reachMyDraw(cl, desc) {
  return cl.waitView(v => v.game && v.game.phase === 'turn' && v.game.turn === v.you && v.game.stage === 'draw', desc, 45000);
}
async function takeTurn(cl) {
  cl.send({ t: 'act', a: 'draw', source: 'deck' });
  const v = await cl.waitView(x => x.game && x.game.stage === 'act' && x.game.myHand && x.game.myHand.length > 0, 'my act stage', 15000);
  const drawn = v.game.myHand[v.game.myHand.length - 1];
  cl.send({ t: 'act', a: 'discard', cardId: drawn.id });
  await sleep(300);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-save-'));
  seedStore(dir);
  const PORT = 8971;
  let server = await startServer(PORT, dir);
  try {
    const cl = new Client(PORT);
    await cl.openP;
    cl.send({ t: 'auth', token: 'seedtoken' });
    const a0 = await cl.waitFor(() => cl.authed(), 'initial authed');
    check('seeded account authed at rank 10 with no save', a0.acct.rank === 10 && a0.saved === null && a0.inRoom === false, 'rank=' + a0.acct.rank);

    /* ---- 1. start a solo game and play two turns ---- */
    cl.send({ t: 'startSingle' });
    await cl.waitView(v => v.inGame && v.game && v.game.phase === 'arrange', 'solo arrange phase');
    cl.send({ t: 'ready' });
    await reachMyDraw(cl, 'first turn (draw)');
    await takeTurn(cl);
    await reachMyDraw(cl, 'second turn (draw)');
    await takeTurn(cl);
    const pre = await reachMyDraw(cl, 'third turn (draw) — fingerprint point');
    const F = fingerprint(pre);
    check('fingerprint captured mid-game', F.myHandIds.length >= 10 && F.deckCount > 0, 'hand=' + F.myHandIds.length + ' deck=' + F.deckCount + ' round=' + F.round);

    /* ---- 2. SAVE & LEAVE ---- */
    cl.send({ t: 'saveLeave' });
    const left = await cl.waitFor(() => cl.leftRoom[cl.leftRoom.length - 1], 'leftRoom after save');
    check('saveLeave releases the room with saved:true', left.saved === true);
    const a1 = await cl.waitFor(() => { const a = cl.authed(); return a && a.saved ? a : null; }, 'authed with saved summary');
    check('authed carries the saved summary (round + totals)',
      a1.saved.round === F.round && JSON.stringify(a1.saved.seats.map(s => s.total)) === JSON.stringify(F.totals),
      'saved=' + JSON.stringify(a1.saved));
    check('no live room after saving', a1.inRoom === false);
    await sleep(700); // the store persists on a 250ms debounce
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8'));
    check('save is in the durable store on disk', !!(disk.saves && disk.saves.SEEDUSER && disk.saves.SEEDUSER.round === F.round));
    check('disk save holds the exact hand card ids',
      !!disk.saves && JSON.stringify(disk.saves.SEEDUSER.seats.find(s => s.acct === 'SEEDUSER').hand.map(c => c.id)) === JSON.stringify(F.myHandIds));

    /* ---- 3. new games are refused while the save exists ---- */
    cl.send({ t: 'startSingle' });
    const e1 = await cl.waitError(SAVE_BLOCK, 'startSingle refused');
    check('starting a new solo game is refused with the notice', e1.includes(SAVE_BLOCK), e1);
    cl.send({ t: 'createRoom' });
    await cl.waitError(SAVE_BLOCK, 'createRoom refused');
    check('creating a multiplayer room is refused with the notice', true);
    cl.send({ t: 'quickGame' });
    await cl.waitError(SAVE_BLOCK, 'quickGame refused');
    check('Quick Game is refused with the notice', true);

    /* ---- 4. RESUME matches the fingerprint exactly ---- */
    const mark = cl.msgs.length;
    cl.send({ t: 'resumeSaved' });
    const resumed = await cl.waitFreshView(mark, v => v.inGame && !!v.game, 'first in-game view after resume', 20000);
    const F2 = fingerprint(resumed);
    check('resumed game matches the pre-save fingerprint exactly', sameFp(F, F2),
      sameFp(F, F2) ? '' : 'pre=' + JSON.stringify(F) + ' post=' + JSON.stringify(F2));
    check('the save is consumed on resume', cl.authed().saved === null);

    /* ---- 5. save again, ABANDON: exactly -2, account freed ---- */
    cl.send({ t: 'saveLeave' });
    await cl.waitFor(() => cl.leftRoom.length >= 2, 'second save leftRoom');
    await cl.waitFor(() => { const a = cl.authed(); return a && a.saved ? a : null; }, 'second save summary');
    cl.send({ t: 'abandonSaved' });
    const a3 = await cl.waitFor(() => { const a = cl.authed(); return a && a.saved === null && a.acct.rank === 8 ? a : null; }, 'authed after abandon', 10000);
    check('ABANDON applies exactly -2 rank (10 -> 8) and clears the save', a3.acct.rank === 8 && a3.saved === null, 'rank=' + a3.acct.rank);
    cl.send({ t: 'startSingle' });
    await cl.waitView(v => v.inGame && v.game && v.game.phase === 'arrange', 'new game after abandon');
    check('account can start a new game after abandoning', true);

    /* ---- 6. save survives a server restart ---- */
    cl.send({ t: 'ready' });
    const pre2 = await reachMyDraw(cl, 'turn in the fresh game');
    const F3 = fingerprint(pre2);
    cl.send({ t: 'saveLeave' });
    await cl.waitFor(() => cl.leftRoom.length >= 3, 'third save leftRoom');
    await sleep(700);
    cl.ws.close();
    server.kill();
    await sleep(600);
    server = await startServer(PORT, dir);
    const cl2 = new Client(PORT);
    await cl2.openP;
    cl2.send({ t: 'auth', token: 'seedtoken' });
    const a4 = await cl2.waitFor(() => { const a = cl2.authed(); return a && a.saved ? a : null; }, 'authed with save after restart');
    check('save survives a full server restart', a4.saved.round === F3.round, 'saved=' + JSON.stringify(a4.saved));
    const mark2 = cl2.msgs.length;
    cl2.send({ t: 'resumeSaved' });
    const resumed2 = await cl2.waitFreshView(mark2, v => v.inGame && !!v.game, 'resumed view after restart', 20000);
    check('post-restart resume matches the pre-kill fingerprint', sameFp(F3, fingerprint(resumed2)));
    cl2.ws.close();

    /* ---- 7. multiplayer save attempt is refused ---- */
    const PORT2 = 8972;
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-save-mp-'));
    const server2 = await startServer(PORT2, dir2);
    try {
      const host = new Client(PORT2);
      await host.openP;
      host.send({ t: 'createAccount', name: 'Hosty' });
      await host.waitFor(() => host.authed(), 'host authed');
      host.send({ t: 'createRoom' });
      await host.waitView(v => v.phase === 'lobby', 'multiplayer lobby');
      host.send({ t: 'lobby', a: 'addBots' });
      host.send({ t: 'lobby', a: 'start' });
      await host.waitView(v => v.inGame && !!v.game, 'multiplayer game started');
      host.send({ t: 'saveLeave' });
      const err = await host.waitError('Saving is only available', 'multiplayer save refusal');
      check('save attempt in a multiplayer game is refused', err.includes('Saving is only available during a single-player game.'), err);
      check('no leftRoom was issued for the refused save', host.leftRoom.length === 0);
      const markH = host.msgs.length;
      host.send({ t: 'ready' }); // any action proves the game is still live
      const still = await host.waitFreshView(markH, v => v.inGame && !!v.game, 'game still live after refused save');
      check('the multiplayer game carries on after the refused save', !!still);
      host.ws.close();
    } finally {
      server2.kill();
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    try { server.kill(); } catch (e) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(err => { console.error('test-save crashed:', err); process.exit(1); });
