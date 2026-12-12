#!/usr/bin/env node
/* Automated checks for the LIVE-DISCARD rule (the user's standing rule):
   only the newest discard is ever live; a covered discard is dead
   FOREVER — even if the card covering it is taken and it becomes the
   pile top again. Before this fix the exposed card rendered full color
   and the server would happily let the next player draw it.
   The server now tracks game.liveDiscardId (set by doDiscard and by the
   flip, cleared by every take, never promoted to an exposed card),
   applyDraw 'discard' refuses anything but the live card, the view
   carries discardLive, and a draw-path take keeps the readout sticky
   (taken card + credited taker, no fallback to the older card).
   Exercises the REAL server functions extracted from server.js.
   Run: node scripts/test-livediscard.js  (exit 1 on any failure) */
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

/* ============ Load the REAL server functions with stubs ============ */
const mainBlock = sliceBetween(serverSrc, 'function doFlip', 'function botTakeTurn', 'main block');
const viewBlock = sliceBetween(serverSrc, 'function cardPub', 'function send(', 'view block');
const snapBlock = sliceBetween(serverSrc, 'function snapshotGame', 'function removeSeatFromLobby', 'snapshot block');
const prelude = `
  function broadcastRoom() {}
  const __timers = [];
  function later(g, ms, fn) { __timers.push(fn); return __timers.length; }
  const FLIP_BEAT_MS = 1200, BOT_FLIP_MIN_MS = 2800, BOT_FLIP_MAX_MS = 4500, BOT_MINE_MIN_MS = 2200, BOT_MINE_MAX_MS = 3500, BOT_KNOCK_MIN_MS = 1800, BOT_KNOCK_MAX_MS = 4200;
  const R = (a, b) => a;
  function shuffle(a) { return a; }
  function seatBotControlled() { return false; }
  function clearIdleTimer() {}
  function armIdleTimer() {}
  function boardPiles() { return []; }
  function cardPoints(c) { if (c.joker) return 50; if (c.rank === 1) return 20; if (c.rank >= 11) return 10; return c.rank; }
  function handPoints(h) { return h.reduce((t, c) => t + cardPoints(c), 0); }
  function clearGameTimers(g) { g.timers = []; }
  function botTakeTurn() {}
  function maybeFlip() {}
  const store = { accounts: {} };
  const CONTRACT_LABEL = ['2 sets of 3', 'a set of 3 + a run of 4', '2 runs of 4', '3 sets of 3', '2 sets of 3 + a run of 4', 'a set of 3 + 2 runs of 4', '3 runs of 4'];
`;
const api = new Function('crypto', prelude + mainBlock + viewBlock + snapBlock + `
  return { doFlip, flipKnock, beginTurn, resolveMine, resolveWindow, registerKnock, doDiscard, applyDraw, viewFor, snapshotGame, restoreSnapshot, __timers };
`)(require('crypto'));
const { doFlip, resolveMine, resolveWindow, registerKnock, doDiscard, applyDraw, viewFor, snapshotGame, restoreSnapshot, __timers } = api;

/* ============ Fixtures ============ */
const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
function makeSeat(hand) {
  return { hand, down: false, piles: [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: false, connected: true, quit: false };
}
function makeGame(hands) {
  const seats = [0, 1, 2, 3].map(i => makeSeat(hands[i] || []));
  const game = {
    room: null, mode: 'single', round: 1, dealer: 3, phase: 'turn',
    seats, deck: [], discardPile: [], lastDiscard: null, lastDiscardTaker: null, lastDiscardKind: null, flipId: null, flipCard: null, liveDiscardId: null,
    turn: 0, stage: 'act', playsLeft: 0, laidThisTurn: false,
    drawnId: null, drawnFromPile: false, mustDeck: false, flipAvailable: null,
    window: null, outSeat: -1, timers: [], track: { takes: {}, knockInterest: {}, discards: [] },
    snapshots: [], ended: false,
  };
  game.room = { code: 'TST', public: false, mode: 'single', phase: 'game', hostSeat: 0, seats, game };
  return game;
}
const view = g => viewFor(g.room, 0).game;
const topId = g => g.discardPile.length ? g.discardPile[g.discardPile.length - 1].id : null;

/* ============ (a) A covered by B; B taken via MINE! -> exposed A is dead ============ */
{
  const A = C(101, 1, 's'), B = C(102, 13, 'c');
  const g = makeGame([[A, C(111, 4, 'h')], [B, C(112, 6, 'd')], [C(113, 9, 'h')], [C(114, 2, 'c')]]);
  // stocked deck (deck-out rule, 2026-12-11): seat 1's draw must not take
  // the last card, or seat 1's discard would end the round instead of
  // opening the MINE! window this section is about
  g.deck = [C(120, 5, 'd'), C(121, 3, 'h'), C(122, 11, 'c')];
  check('(a) first discard lands and becomes live', doDiscard(g, 0, 101) === true && g.liveDiscardId === 101 && topId(g) === 101);
  resolveWindow(g); // nobody takes it: window expires, seat 1 to draw
  check('(a) untaken discard stays live for the next player', g.liveDiscardId === 101 && view(g).discardLive === true);
  check('(a) next player draws from the deck', applyDraw(g, 1, 'deck') === true && g.stage === 'act');
  check('(a) second discard covers the first and takes over liveness', doDiscard(g, 1, 102) === true && g.liveDiscardId === 102 && topId(g) === 102 && g.discardPile.length === 2);
  resolveMine(g, 2); // seat 2 takes B free with MINE!
  check('(a) MINE! taker holds B', g.seats[2].hand.some(c => c.id === 102));
  check('(a) A is exposed as pile top again', topId(g) === 101 && g.discardPile.length === 1);
  check('(a) exposed A is NOT live (liveDiscardId cleared, not promoted)', g.liveDiscardId === null);
  check('(a) view reports discardLive:false with A on top', view(g).discardLive === false && view(g).discardTop.id === 101);
  check('(a) readout still shows the taken B with its taker credited', g.lastDiscard.id === 102 && g.lastDiscardTaker === 2);
  // stage the following seat's draw facing the exposed A
  g.turn = 3; g.stage = 'draw'; g.mustDeck = false;
  const handBefore = g.seats[3].hand.length;
  check('(a) draw of the exposed dead A is REFUSED', applyDraw(g, 3, 'discard') === false);
  check('(a) refusal changed nothing', g.seats[3].hand.length === handBefore && topId(g) === 101 && g.stage === 'draw');
}

/* ============ (b) flip covered by the first discard; discard knocked -> flip is dead ============ */
{
  const F = C(201, 1, 's'), D = C(202, 12, 'h');
  const g = makeGame([[D, C(211, 3, 'd')], [C(212, 4, 'c')], [C(213, 8, 'h')], [C(214, 6, 's')]]);
  g.deck = [F];
  const t0 = __timers.length;
  doFlip(g);
  check('(b) flip card is the live pile card', g.flipCard && g.flipCard.id === 201 && g.liveDiscardId === 201 && g.lastDiscardKind === 'flip');
  __timers[t0](); // the no-knock timeout: flip seeds the pile, first seat (left of dealer 3) is up with the flip on offer
  check('(b) flip seeds the pile and stays live', topId(g) === 201 && g.liveDiscardId === 201 && g.turn === 0 && g.stage === 'draw');
  g.deck = [C(220, 7, 'c'), C(222, 2, 'd'), C(223, 9, 'h')]; // stocked: the draw must not empty the deck (deck-out rule) or the discard ends the round
  check('(b) first player draws from the deck instead', applyDraw(g, 0, 'deck') === true);
  check('(b) first discard covers the flip and becomes live', doDiscard(g, 0, 202) === true && g.liveDiscardId === 202 && topId(g) === 202 && g.discardPile.length === 2);
  check('(b) knock registers', registerKnock(g, 2) === true);
  g.deck = [C(224, 4, 'd'), C(221, 8, 's')]; // penalty pops the LAST card (221) and one must remain, or the round ends before the next seat is up
  resolveWindow(g);
  check('(b) knocker holds the discard and the penalty card', g.seats[2].hand.some(c => c.id === 202) && g.seats[2].hand.some(c => c.id === 221));
  check('(b) flip card is exposed on top again', topId(g) === 201 && g.discardPile.length === 1);
  check('(b) exposed flip is NOT live', g.liveDiscardId === null && view(g).discardLive === false && view(g).discardTop.id === 201);
  check('(b) next seat is up, forced to the deck', g.turn === 1 && g.stage === 'draw' && g.mustDeck === true);
  check('(b) draw refused under mustDeck', applyDraw(g, 1, 'discard') === false);
  g.mustDeck = false; // isolate the liveness gate from the mustDeck gate
  check('(b) draw STILL refused on liveness alone', applyDraw(g, 1, 'discard') === false && topId(g) === 201 && g.seats[1].hand.length === 1);
  check('(b) readout shows the knocked discard, winner credited', g.lastDiscard.id === 202 && g.lastDiscardTaker === 2);
}

/* ============ (c) fresh discard after the window IS takeable ============ */
{
  const A = C(301, 10, 'd');
  const g = makeGame([[A, C(311, 2, 'h')], [C(312, 5, 's')], [C(313, 7, 'h')], [C(314, 9, 'c')]]);
  g.deck = [C(320, 3, 'h'), C(321, 6, 'c')]; // stocked deck: with an empty deck this discard would end the round (deck-out rule) instead of opening a window
  doDiscard(g, 0, 301);
  resolveWindow(g); // window expires untaken -> seat 1 draws
  check('(c) fresh discard is live after the window', g.liveDiscardId === 301 && view(g).discardLive === true);
  check('(c) next player takes it as their draw', applyDraw(g, 1, 'discard') === true && g.seats[1].hand.some(c => c.id === 301));
  check('(c) the take clears liveness', g.liveDiscardId === null && g.discardPile.length === 0);
}

/* ============ (d) draw-path take: taker credited, readout does NOT fall back ============ */
{
  const UNDER = C(401, 3, 'c'), A = C(402, 9, 'd');
  const g = makeGame([[], [C(411, 5, 'h')], [], []]);
  g.discardPile = [UNDER, A];
  g.lastDiscard = A; g.lastDiscardKind = 'discard'; g.lastDiscardTaker = null; g.liveDiscardId = 402;
  g.turn = 1; g.stage = 'draw';
  check('(d) draw of the live card succeeds', applyDraw(g, 1, 'discard') === true);
  check('(d) readout keeps showing the TAKEN card (no fallback to the older card)', g.lastDiscard.id === 402);
  check('(d) readout credits the draw taker', g.lastDiscardTaker === 1 && g.lastDiscardKind === 'discard');
  check('(d) the older card is the pile top now, and it is dead', topId(g) === 401 && g.liveDiscardId === null);
}
{
  // (d2) flip readout taken via the flip draw keeps kind 'flip' + taker
  const F = C(421, 1, 's');
  const g = makeGame([[C(422, 6, 'h')], [], [], []]);
  g.discardPile = [F];
  g.lastDiscard = F; g.lastDiscardKind = 'flip'; g.lastDiscardTaker = null; g.flipId = 421; g.liveDiscardId = 421;
  g.flipAvailable = F; g.turn = 0; g.stage = 'draw';
  check('(d2) flip draw succeeds', applyDraw(g, 0, 'flip') === true);
  check('(d2) readout keeps the flip card, kind stays flip, taker credited',
    g.lastDiscard.id === 421 && g.lastDiscardKind === 'flip' && g.lastDiscardTaker === 0);
  check('(d2) flip take clears liveness and empties the pile', g.liveDiscardId === null && g.discardPile.length === 0);
}

/* ============ (e) no live card: the deck draw still works normally ============ */
{
  const g = makeGame([[], [], [C(511, 11, 'h')], []]);
  g.discardPile = [C(501, 1, 's')]; // exposed dead card
  g.liveDiscardId = null;
  g.deck = [C(502, 4, 'h'), C(503, 6, 's')];
  g.turn = 2; g.stage = 'draw';
  check('(e) deck draw succeeds with a dead card on the pile', applyDraw(g, 2, 'deck') === true && g.seats[2].hand.some(c => c.id === 503) && g.stage === 'act');
  check('(e) dead card still sits on the pile, still not live', topId(g) === 501 && g.liveDiscardId === null);
}

/* ============ (f) NO reshuffle (rule change 2026-12-11): an empty deck is never rebuilt ============ */
{
  const g = makeGame([[], [], [], []]);
  g.discardPile = [C(601, 2, 'd'), C(602, 8, 'h'), C(603, 12, 's')];
  g.liveDiscardId = 603; g.deck = [];
  g.turn = 0; g.stage = 'draw';
  check('(f) deck draw with an empty deck is refused — no reshuffle rebuilds it', applyDraw(g, 0, 'deck') === false);
  check('(f) the discard pile is untouched (live top still on top, still live)', topId(g) === 603 && g.liveDiscardId === 603 && g.discardPile.length === 3 && g.deck.length === 0);
  check('(f) the live discard can still be taken instead', applyDraw(g, 0, 'discard') === true && g.seats[0].hand.some(c => c.id === 603));
}

/* ============ (g) snapshot round-trip carries liveDiscardId ============ */
{
  const g = makeGame([[C(701, 3, 's')], [], [], []]);
  g.liveDiscardId = 777;
  snapshotGame(g);
  g.liveDiscardId = null;
  check('(g) restore brings liveDiscardId back', restoreSnapshot(g) === true && g.liveDiscardId === 777);
}

/* ============ Source assertions ============ */
check('doDiscard makes the new discard the live card', fnBody(serverSrc, 'function doDiscard', 'doDiscard').includes('game.liveDiscardId = card.id'));
check('doFlip makes the flip card live', fnBody(serverSrc, 'function doFlip', 'doFlip').includes('game.liveDiscardId = game.flipCard.id'));
check('applyDraw refuses a non-live pile top', fnBody(serverSrc, 'function applyDraw', 'applyDraw').includes('top.id !== game.liveDiscardId'));
check('applyDraw no longer reassigns the readout to an older card', !fnBody(serverSrc, 'function applyDraw', 'applyDraw').includes('game.lastDiscard = game.discardPile'));
check('resolveMine clears liveness on a take', fnBody(serverSrc, 'function resolveMine', 'resolveMine').includes('game.liveDiscardId === w.card.id'));
check('resolveWindow clears liveness on a steal', fnBody(serverSrc, 'function resolveWindow', 'resolveWindow').includes('game.liveDiscardId === w.card.id'));
check('flipKnock clears liveness on a race win', fnBody(serverSrc, 'function flipKnock', 'flipKnock').includes('game.liveDiscardId === c.id'));
check('viewFor exposes discardLive', fnBody(serverSrc, 'function viewFor', 'viewFor').includes('discardLive:'));
check('snapshot persists liveDiscardId', fnBody(serverSrc, 'function snapshotGame', 'snapshotGame').includes('liveDiscardId: game.liveDiscardId'));
check('restore reads liveDiscardId back', fnBody(serverSrc, 'function restoreSnapshot', 'restoreSnapshot').includes('liveDiscardId: d.liveDiscardId'));
check('bots only reach for a live discard (and fall back to the deck)', fnBody(serverSrc, 'function botTakeTurn', 'botTakeTurn').includes('liveDiscardId'));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
