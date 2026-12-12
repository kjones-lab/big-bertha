#!/usr/bin/env node
/* Automated checks for the window-take duplication fix:
   a card taken through the knock window (MINE! or a knock steal) — or won
   in the flip race — must LEAVE the discard pile exactly once. Before the
   fix, resolveMine/resolveWindow handed w.card to the taker while it stayed
   on the pile, so the same card id lived in a hand and on the pile at once.
   Exercises the REAL server functions (doDiscard, openWindow, registerKnock,
   resolveMine, resolveWindow, flipKnock, takeFromPile) extracted from
   server.js and driven against fixture games.
   NOTE (deck-out rule, 2026-12-11): a discard that lands with an EMPTY
   deck now ends the round instead of opening a window, so the window
   scenarios below stock the deck with filler cards — they are about
   window takes, not the deck-out ending (covered in test-deckout.js).
   Run: node scripts/test-windowtake.js  (exit 1 on any failure) */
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

/* ============ Load the REAL server game functions with stubs ============ */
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
  function boardPiles() { return []; }
  function cardPoints(c) { if (c.joker) return 50; if (c.rank === 1) return 20; if (c.rank >= 11) return 10; return c.rank; }
  function handPoints(h) { return h.reduce((t, c) => t + cardPoints(c), 0); }
  function clearGameTimers(g) { g.timers = []; }
  function botTakeTurn() {}
  function maybeFlip() {}
`;
const api = new Function('crypto', prelude + mainBlock + `
  return { flipKnock, beginTurn, resolveMine, resolveWindow, registerKnock, doDiscard, takeFromPile };
`)(require('crypto'));
const { flipKnock, resolveMine, resolveWindow, registerKnock, doDiscard, takeFromPile } = api;

/* ============ Fixtures ============ */
const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
function makeSeat(hand) {
  return { hand, down: false, piles: [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: false, connected: true, quit: false };
}
function makeGame(seat0Hand) {
  const seats = [makeSeat(seat0Hand), makeSeat([]), makeSeat([]), makeSeat([])];
  return {
    room: {}, mode: 'single', round: 1, dealer: 3, phase: 'turn',
    seats, deck: [], discardPile: [], lastDiscard: null, lastDiscardTaker: null, lastDiscardKind: null, flipId: null, flipCard: null,
    turn: 0, stage: 'act', playsLeft: 0, laidThisTurn: false,
    drawnId: null, drawnFromPile: false, mustDeck: false, flipAvailable: null,
    window: null, outSeat: -1, timers: [], track: { takes: {}, knockInterest: {}, discards: [] },
    snapshots: [], ended: false,
  };
}
/* Count a card id across every place a physical card can live: all hands,
   all board piles, the discard pile, the deck, and the flip slot. A real
   card must appear EXACTLY once. */
function countEverywhere(g, id) {
  let n = 0;
  const hit = c => { if (c && c.id === id) n++; };
  g.seats.forEach(s => {
    s.hand.forEach(hit);
    (s.piles || []).forEach(p => (p.entries || []).forEach(e => hit(e.card || e)));
  });
  g.discardPile.forEach(hit);
  g.deck.forEach(hit);
  if (g.flipCard) hit(g.flipCard);
  return n;
}
const QD = () => C(500, 12, 'd'); // the Q♦ from the user's screenshot
const UNDER = () => C(499, 3, 'c'); // the card sitting under it on the pile
function discarderHand() { return [QD(), C(501, 4, 'h'), C(502, 6, 's')]; }

/* ============ (a) discard -> MINE! take: card leaves the pile ============ */
{
  const g = makeGame(discarderHand());
  g.discardPile = [UNDER()];
  g.deck = [C(530, 2, 'h'), C(531, 4, 'c'), C(532, 8, 'd')]; // stocked deck: this discard opens a window, not the deck-out ending
  check('(a) discard lands and opens the window', doDiscard(g, 0, 500) === true && g.phase === 'window' && g.discardPile.length === 2);
  resolveMine(g, 1); // next seat takes it free with MINE!
  check('(a) pile shrank by 1 after the MINE! take', g.discardPile.length === 1, 'len=' + g.discardPile.length);
  check('(a) pile top is now the previous card', g.discardPile[g.discardPile.length - 1].id === 499);
  check('(a) taken card is in the taker\'s hand', g.seats[1].hand.some(c => c.id === 500));
  check('(a) Q♦ exists exactly once across hands+piles+deck', countEverywhere(g, 500) === 1, 'count=' + countEverywhere(g, 500));
  check('(a) readout still shows the taken card, taker credited',
    g.lastDiscard && g.lastDiscard.id === 500 && g.lastDiscardKind === 'discard' && g.lastDiscardTaker === 1);
}

/* ============ (b) discard -> knock steal: card leaves the pile, penalty dealt ============ */
{
  const g = makeGame(discarderHand());
  g.seats[2].hand = [C(510, 3, 'h')];
  g.discardPile = [UNDER()];
  g.deck = [C(520, 5, 'c'), C(521, 9, 'h')]; // penalty pops the last card
  doDiscard(g, 0, 500);
  check('(b) knock registers', registerKnock(g, 2) === true);
  const before = g.seats[2].hand.length;
  resolveWindow(g);
  check('(b) winner holds the stolen card AND the penalty card',
    g.seats[2].hand.some(c => c.id === 500) && g.seats[2].hand.some(c => c.id === 521) && g.seats[2].hand.length === before + 2);
  check('(b) pile shrank by 1, previous card on top', g.discardPile.length === 1 && g.discardPile[0].id === 499);
  check('(b) Q♦ exists exactly once', countEverywhere(g, 500) === 1, 'count=' + countEverywhere(g, 500));
  check('(b) penalty card exists exactly once', countEverywhere(g, 521) === 1, 'count=' + countEverywhere(g, 521));
  check('(b) readout credits the knock winner', g.lastDiscardTaker === 2 && g.lastDiscard.id === 500);
  check('(b) turn passes to the next seat', g.turn === 1);
}

/* ============ (c) flip knock: flip card is not left on the pile ============ */
{
  const g = makeGame(discarderHand());
  const flip = C(600, 7, 's');
  g.phase = 'flip'; g.flipCard = flip;
  g.lastDiscard = flip; g.lastDiscardKind = 'flip'; g.flipId = 600;
  g.discardPile = []; // during the race the flip card is not on the pile yet
  flipKnock(g, 2);
  check('(c) race winner holds the flip card', g.seats[2].hand.some(c => c.id === 600));
  check('(c) flip card is not in the discard pile', !g.discardPile.some(c => c.id === 600));
  check('(c) flip card exists exactly once', countEverywhere(g, 600) === 1, 'count=' + countEverywhere(g, 600));
  check('(c) readout credits the race winner, still labelled flip', g.lastDiscardTaker === 2 && g.lastDiscardKind === 'flip');
}
{
  // (c2) defensive: even if the flip card somehow sits on the pile when the
  // race is won, flipKnock removes it — hand and pile can never both hold it.
  const g = makeGame(discarderHand());
  const flip = C(600, 7, 's');
  g.phase = 'flip'; g.flipCard = flip;
  g.lastDiscard = flip; g.lastDiscardKind = 'flip'; g.flipId = 600;
  g.discardPile = [flip];
  flipKnock(g, 2);
  check('(c2) flip card removed from the pile on a flip knock', !g.discardPile.some(c => c.id === 600) && countEverywhere(g, 600) === 1);
}

/* ============ (d) window expires with no take: card REMAINS the pile top ============ */
{
  const g = makeGame(discarderHand());
  g.discardPile = [UNDER()];
  g.deck = [C(530, 2, 'h'), C(531, 4, 'c'), C(532, 8, 'd')]; // stocked deck: window opens normally
  doDiscard(g, 0, 500);
  const lenAfterDiscard = g.discardPile.length;
  resolveWindow(g); // nobody knocked
  check('(d) untaken card stays on the pile', g.discardPile.length === lenAfterDiscard && g.discardPile[g.discardPile.length - 1].id === 500);
  check('(d) next seat does not hold the card', !g.seats[1].hand.some(c => c.id === 500));
  check('(d) Q♦ exists exactly once', countEverywhere(g, 500) === 1, 'count=' + countEverywhere(g, 500));
  check('(d) no taker credited', g.lastDiscardTaker === null);
  check('(d) turn passes to the next seat', g.turn === 1);
}

/* ============ takeFromPile unit behavior ============ */
{
  const g = makeGame([]);
  g.discardPile = [C(700, 2, 'h'), C(701, 8, 'c'), C(702, 11, 'd')];
  check('(u) takeFromPile removes the top card by id', takeFromPile(g, C(702, 11, 'd')) === true && g.discardPile.length === 2 && g.discardPile[1].id === 701);
  check('(u) takeFromPile on a missing id is a no-op', takeFromPile(g, C(799, 1, 's')) === false && g.discardPile.length === 2);
}

/* ============ Source assertions ============ */
check('takeFromPile helper exists', fnBody(serverSrc, 'function takeFromPile', 'takeFromPile').includes('game.discardPile.splice(i, 1)'));
check('resolveMine removes the taken card from the pile', fnBody(serverSrc, 'function resolveMine', 'resolveMine').includes('takeFromPile(game, w.card)'));
check('resolveWindow removes the stolen card from the pile', fnBody(serverSrc, 'function resolveWindow', 'resolveWindow').includes('takeFromPile(game, w.card)'));
check('flipKnock removes the flip card from the pile defensively', fnBody(serverSrc, 'function flipKnock', 'flipKnock').includes('takeFromPile(game, c)'));
check('takeFromPile does not touch the readout state', !fnBody(serverSrc, 'function takeFromPile', 'takeFromPile').includes('lastDiscard'));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
