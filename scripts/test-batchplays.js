#!/usr/bin/env node
/* Automated checks for BATCH PILE PLAYS (Item 3): a down player selects
   up to playsLeft cards and applies all their pile plays in one ordered,
   ALL-OR-NOTHING batch (server action 'pilePlays'). Plays validate
   sequentially against the evolving board — chaining onto the same run
   and joker replacements that reshape a run mid-batch are legal — and
   any illegal step rolls the whole batch back (board, hand, playsLeft,
   jokersUsed untouched). Exercises the REAL applyPilePlay/applyPilePlays
   extracted from server.js.
   Run: node scripts/test-batchplays.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');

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

const mainBlock = sliceBetween(serverSrc, 'function doFlip', 'function botTakeTurn', 'main block');
const prelude = `
  function broadcastRoom() {}
  function later() { return 0; }
  const FLIP_BEAT_MS = 1200, BOT_FLIP_MIN_MS = 2800, BOT_FLIP_MAX_MS = 4500, BOT_MINE_MIN_MS = 2200, BOT_MINE_MAX_MS = 3500, BOT_KNOCK_MIN_MS = 1800, BOT_KNOCK_MAX_MS = 4200;
  const R = (a, b) => a;
  function shuffle(a) { return a; }
  function seatBotControlled() { return false; }
  function clearIdleTimer() {}
  function armIdleTimer() {}
  function boardPiles(game) { const piles = []; game.seats.forEach((s, i) => (s.piles || []).forEach(p => piles.push({ ...p, owner: i }))); return piles; }
  function cardPoints(c) { if (c.joker) return 50; if (c.rank === 1) return 20; if (c.rank >= 11) return 10; return c.rank; }
  function handPoints(h) { return h.reduce((t, c) => t + cardPoints(c), 0); }
  function clearGameTimers(g) { g.timers = []; }
  function botTakeTurn() {}
  function maybeFlip() {}
  const store = { accounts: {} };
  function saveStore() {}
`;
const pileHelpers = ['function pileView', 'function findPile', 'function pilePlaysFor']
  .map(sig => fnBody(serverSrc, sig, sig)).join('\n');
const api = new Function('crypto', prelude + pileHelpers + mainBlock + `
  return { applyPilePlay, applyPilePlays, allPlaysFor };
`)(require('crypto'));
const { applyPilePlay, applyPilePlays, allPlaysFor } = api;

/* ============ Fixtures ============ */
const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
let pileIdSeq = 9000;
function runPile(suit, entries) { // entries: [{card, as, moves}]
  return { id: pileIdSeq++, type: 'run', suit, entries: entries.map(e => ({ card: e.card, as: e.as, moves: e.moves || 0 })) };
}
function setPile(rank, cards) {
  return { id: pileIdSeq++, type: 'set', rank, entries: cards.map(c => ({ card: c, as: rank, moves: 0 })) };
}
function makeSeat(hand, down) {
  return { hand, down: !!down, piles: [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: false, connected: true, quit: false };
}
function makeGame(seat0Hand) {
  const seats = [makeSeat(seat0Hand, true), makeSeat([], true), makeSeat([], true), makeSeat([], true)];
  const game = {
    room: null, mode: 'multi', round: 5, dealer: 3, phase: 'turn',
    seats, deck: [], discardPile: [], lastDiscard: null, lastDiscardTaker: null, lastDiscardKind: null, flipId: null, flipCard: null, liveDiscardId: null, flipBeat: false,
    turn: 0, stage: 'act', playsLeft: 3, laidThisTurn: false,
    drawnId: null, drawnFromPile: false, mustDeck: false, flipAvailable: null,
    window: null, outSeat: -1, timers: [], track: { takes: {}, knockInterest: {}, discards: [] },
    snapshots: [], ended: false,
  };
  game.room = { code: 'TST', public: false, mode: 'multi', phase: 'game', hostSeat: 0, seats, game };
  return game;
}
const runAs = pile => pile.entries.map(e => e.as).join(',');
const handIds = s => s.hand.map(c => c.id).join(',');

/* ============ (a) two cards chaining onto the same run ============ */
{
  const g = makeGame([C(1, 4, 'h'), C(2, 3, 'h'), C(3, 13, 's'), C(4, 12, 'd')]);
  const run = runPile('h', [5, 6, 7, 8].map((r, i) => ({ card: C(50 + i, r, 'h'), as: r })));
  g.seats[1].piles = [run];
  // 3♥ is NOT playable first (run is 5-8); it only chains after 4♥ lands
  check('(a) setup: 3♥ alone has no play on the 5-8 run', !allPlaysFor(g, 0).some(p => p.cardId === 2));
  const ok = applyPilePlays(g, 0, [
    { cardId: 1, pileId: run.id, kind: 'run-extend', as: 4 },
    { cardId: 2, pileId: run.id, kind: 'run-extend', as: 3 },
  ]);
  check('(a) chained batch succeeds', ok === true);
  check('(a) run grew to 3..8 in order', runAs(run) === '3,4,5,6,7,8', runAs(run));
  check('(a) both cards left the hand', handIds(g.seats[0]) === '3,4', handIds(g.seats[0]));
  check('(a) exactly 2 plays consumed', g.playsLeft === 1, 'playsLeft=' + g.playsLeft);
}

/* ============ (b) an illegal second play rolls EVERYTHING back ============ */
{
  const g = makeGame([C(1, 4, 'h'), C(2, 13, 's'), C(3, 12, 'd')]);
  const run = runPile('h', [5, 6, 7, 8].map((r, i) => ({ card: C(50 + i, r, 'h'), as: r })));
  const set9 = setPile(9, [C(60, 9, 's'), C(61, 9, 'h'), C(62, 9, 'd')]);
  g.seats[1].piles = [run];
  g.seats[2].piles = [set9];
  const ok = applyPilePlays(g, 0, [
    { cardId: 1, pileId: run.id, kind: 'run-extend', as: 4 },   // legal
    { cardId: 2, pileId: set9.id, kind: 'set-add' },            // K♠ on a set of 9s: illegal
  ]);
  check('(b) batch with an illegal step is refused', ok === false);
  check('(b) board unchanged (run still 5-8, set still 3 entries)', runAs(run) === '5,6,7,8' && set9.entries.length === 3);
  check('(b) hand unchanged', handIds(g.seats[0]) === '1,2,3', handIds(g.seats[0]));
  check('(b) playsLeft unchanged', g.playsLeft === 3);
  check('(b) jokersUsed unchanged', g.seats[0].jokersUsed === 0);
}

/* ============ (c) joker replacement reshapes the run for the next card ============ */
{
  const g = makeGame([C(1, 7, 's'), C(2, 4, 's'), C(3, 12, 'd')]);
  const jokerCard = C(70, 0, 'j', true);
  const run = runPile('s', [
    { card: C(71, 6, 's'), as: 6 }, { card: jokerCard, as: 7 },
    { card: C(73, 8, 's'), as: 8 }, { card: C(74, 9, 's'), as: 9 },
  ]);
  g.seats[1].piles = [run];
  // 4♠ is illegal while the run sits at 6-9; after 7♠ replaces the joker
  // and the joker re-lands at 5, the run is 5-9 and 4♠ extends it.
  check('(c) setup: 4♠ alone has no play on the 6-9 run', !allPlaysFor(g, 0).some(p => p.cardId === 2));
  const ok = applyPilePlays(g, 0, [
    { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70, jokerNewAs: 5 },
    { cardId: 2, pileId: run.id, kind: 'run-extend', as: 4 },
  ]);
  check('(c) replace-then-extend batch succeeds', ok === true);
  check('(c) run is now 4..9 with the natural 7♠ in place', runAs(run) === '4,5,6,7,8,9', runAs(run));
  const jEntry = run.entries.find(e => e.card.joker);
  check('(c) joker sits at 5 with 1 move used', !!jEntry && jEntry.as === 5 && jEntry.moves === 1);
  check('(c) 2 plays consumed, no joker "used" from hand (the moved joker was already on the board)',
    g.playsLeft === 1 && g.seats[0].jokersUsed === 0);
}

/* ============ (d) over-length, duplicate, and foreign-card batches ============ */
{
  const g = makeGame([C(1, 4, 'h'), C(2, 9, 'h'), C(3, 9, 'c'), C(4, 5, 'd')]);
  const run = runPile('h', [5, 6, 7, 8].map((r, i) => ({ card: C(50 + i, r, 'h'), as: r })));
  const set9 = setPile(9, [C(60, 9, 's'), C(61, 9, 'd'), C(62, 9, 'c')]);
  g.seats[1].piles = [run, set9];
  g.playsLeft = 2;
  check('(d) batch longer than playsLeft is rejected', applyPilePlays(g, 0, [
    { cardId: 1, pileId: run.id, kind: 'run-extend', as: 4 },
    { cardId: 2, pileId: set9.id, kind: 'set-add' },
    { cardId: 3, pileId: set9.id, kind: 'set-add' },
  ]) === false && g.playsLeft === 2 && handIds(g.seats[0]) === '1,2,3,4');
  g.playsLeft = 3;
  check('(d) batch naming the same card twice is rejected', applyPilePlays(g, 0, [
    { cardId: 2, pileId: set9.id, kind: 'set-add' },
    { cardId: 2, pileId: set9.id, kind: 'set-add' },
  ]) === false && set9.entries.length === 3 && g.playsLeft === 3);
  check('(d) batch naming a card not in hand is rejected', applyPilePlays(g, 0, [
    { cardId: 999, pileId: set9.id, kind: 'set-add' },
  ]) === false && g.playsLeft === 3);
  check('(d) empty / non-array batches are rejected', applyPilePlays(g, 0, []) === false && applyPilePlays(g, 0, null) === false);
}

/* ============ (e) guards: not down / laid this turn / wrong stage ============ */
{
  const g = makeGame([C(1, 9, 'h'), C(2, 5, 'd')]);
  const set9 = setPile(9, [C(60, 9, 's'), C(61, 9, 'd'), C(62, 9, 'c')]);
  g.seats[1].piles = [set9];
  g.seats[0].down = false;
  check('(e) a not-down player cannot batch', applyPilePlays(g, 0, [{ cardId: 1, pileId: set9.id, kind: 'set-add' }]) === false);
  g.seats[0].down = true; g.laidThisTurn = true;
  check('(e) no pile plays on the laydown turn (batch)', applyPilePlays(g, 0, [{ cardId: 1, pileId: set9.id, kind: 'set-add' }]) === false);
  g.laidThisTurn = false; g.stage = 'draw';
  check('(e) no batch before the draw', applyPilePlays(g, 0, [{ cardId: 1, pileId: set9.id, kind: 'set-add' }]) === false);
  g.stage = 'act';
  check('(e) legal single-card batch works through the batch path', applyPilePlays(g, 0, [{ cardId: 1, pileId: set9.id, kind: 'set-add' }]) === true && set9.entries.length === 4 && g.playsLeft === 2);
}

/* ============ (f) joker from hand counts exactly like the single path ============ */
{
  const mk = () => {
    const g = makeGame([C(1, 0, 'j', true), C(2, 5, 'd'), C(3, 6, 'c')]);
    const run = runPile('h', [5, 6, 7, 8].map((r, i) => ({ card: C(50 + i, r, 'h'), as: r })));
    g.seats[1].piles = [run];
    return { g, run };
  };
  const a = mk();
  check('(f) single path: joker extend works', applyPilePlay(a.g, 0, { cardId: 1, pileId: a.run.id, kind: 'run-extend', as: 9 }) === true);
  const b = mk();
  check('(f) batch path: joker extend works', applyPilePlays(b.g, 0, [{ cardId: 1, pileId: b.run.id, kind: 'run-extend', as: 9 }]) === true);
  check('(f) jokersUsed accounting matches (1 each)', a.g.seats[0].jokersUsed === 1 && b.g.seats[0].jokersUsed === 1);
  check('(f) playsLeft accounting matches', a.g.playsLeft === b.g.playsLeft && a.g.playsLeft === 2);
}

/* ============ Source assertions ============ */
check('server routes the pilePlays action', serverSrc.includes("if (m.a === 'pilePlays')") && serverSrc.includes('applyPilePlays(game, myIdx, m.plays)'));
check('batch validates length against playsLeft', fnBody(serverSrc, 'function applyPilePlays', 'applyPilePlays').includes('playsInput.length > game.playsLeft'));
check('batch rejects duplicate cards', fnBody(serverSrc, 'function applyPilePlays', 'applyPilePlays').includes('new Set(ids).size !== ids.length'));
check('single pilePlay path untouched', fnBody(serverSrc, 'function applyPilePlay', 'applyPilePlay').includes("if (!s.down || game.laidThisTurn || game.playsLeft <= 0) return false;"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
