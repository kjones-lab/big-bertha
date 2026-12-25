#!/usr/bin/env node
/* Automated checks for three fixes shipped together:
   1. Shake-And-Bake rule: the no-re-discard restriction applies ONLY to a
      card picked up from the discard pile (incl. the flip card and MINE!).
      A card drawn from the DECK may legally be discarded the same turn.
      Exercises the REAL server functions (flipKnock, beginTurn, resolveMine,
      applyDraw, doDiscard, chooseBotDiscard, snapshotGame, restoreSnapshot)
      extracted from server.js and driven against fixture games.
   2. Layout FIX A: every .screen gets frost-band clearance —
      padding-top calc(62px + env(safe-area-inset-top)) — so top bars/titles
      sit fully below the iOS Dynamic Island / frost zone in standalone PWA.
   3. Layout FIX B: #status reserves two lines of real flow space
      (min-height + margin + flex:none) so wrapped status text pushes the
      deck/discard row down instead of overlapping its labels.
   4. Readout: the flip card populates the LAST DISCARDED readout at flip
      time (kind 'flip', label FLIP CARD), and a "Taken by ___" line credits
      whoever takes the shown card (flip knock, flip draw, later discard
      draw, MINE!, knock winner) until the next discard lands.
   Run: node scripts/test-shakebake.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');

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
const snapBlock = sliceBetween(serverSrc, 'function snapshotGame', 'function removeSeatFromLobby', 'snapshot block');
const prelude = `
  function broadcastRoom() {}
  function later() { return 0; }
  const FLIP_BEAT_MS = 1200, BOT_FLIP_MIN_MS = 2800, BOT_FLIP_MAX_MS = 4500, BOT_MINE_MIN_MS = 2200, BOT_MINE_MAX_MS = 3500, BOT_KNOCK_MIN_MS = 1800, BOT_KNOCK_MAX_MS = 4200;
  const R = (a, b) => a;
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
const contractsSrc = serverSrc.slice(serverSrc.indexOf('const CONTRACTS'), serverSrc.indexOf('];', serverSrc.indexOf('const CONTRACTS')) + 2);
const api = new Function('crypto', prelude + contractsSrc + mainBlock + snapBlock + `
  return { doFlip, flipKnock, beginTurn, resolveMine, resolveWindow, applyDraw, doDiscard, chooseBotDiscard, snapshotGame, restoreSnapshot };
`)(require('crypto'));
const { doFlip, flipKnock, beginTurn, resolveMine, resolveWindow, applyDraw, doDiscard, chooseBotDiscard, snapshotGame, restoreSnapshot } = api;

/* ============ Fixtures ============ */
const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
function fillerHand(startId, skip) {
  // 11 harmless cards: no 9s, no 5d, no Qc, no jokers; `skip` removes matches
  const pool = [
    C(0, 2, 'h'), C(0, 3, 'c'), C(0, 4, 's'), C(0, 6, 'd'), C(0, 7, 'c'),
    C(0, 8, 'h'), C(0, 10, 's'), C(0, 11, 'd'), C(0, 13, 'h'), C(0, 2, 'd'), C(0, 3, 's'),
  ];
  return pool.filter(c => !(skip && skip(c))).map((c, i) => ({ ...c, id: startId + i }));
}
function makeSeat(hand) {
  return { hand, down: false, piles: [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: false, connected: true, quit: false };
}
function makeGame(seat0Hand) {
  const seats = [makeSeat(seat0Hand), makeSeat([]), makeSeat([]), makeSeat([])];
  return {
    room: {}, mode: 'single', round: 1, dealer: 3, phase: 'arrange',
    seats, deck: [], discardPile: [], lastDiscard: null, lastDiscardTaker: null, lastDiscardKind: null, flipId: null, flipCard: null,
    turn: -1, stage: null, playsLeft: 0, laidThisTurn: false,
    drawnId: null, drawnFromPile: false, mustDeck: false, flipAvailable: null,
    window: null, outSeat: -1, timers: [], track: { takes: {}, knockInterest: {}, discards: [] },
    snapshots: [], ended: false,
  };
}

/* ============ (a) Deck-drawn card CAN be discarded the same turn ============ */
{
  const g = makeGame(fillerHand(100));
  const drawn = C(200, 7, 'h');
  g.deck = [C(210, 4, 'c'), drawn]; // pop() takes the last card
  beginTurn(g, 0, {});
  check('(a) deck draw succeeds', applyDraw(g, 0, 'deck') === true);
  check('(a) deck draw sets drawnId but NOT drawnFromPile', g.drawnId === 200 && g.drawnFromPile === false);
  check('(a) deck-drawn card CAN be discarded the same turn', doDiscard(g, 0, 200) === true);
  check('(a) discarded deck card lands on the pile', g.discardPile[g.discardPile.length - 1].id === 200 && !g.seats[0].hand.some(c => c.id === 200));
}

/* ============ (b) Pile-drawn card CANNOT be re-discarded (no duplicate) ============ */
{
  const g = makeGame(fillerHand(100));
  const pileTop = C(201, 9, 's');
  g.discardPile = [C(211, 6, 'c'), pileTop];
  g.liveDiscardId = 201; // the pile top is the newest discard, i.e. the live one
  beginTurn(g, 0, {});
  check('(b) discard-pile draw succeeds', applyDraw(g, 0, 'discard') === true);
  check('(b) pile draw sets drawnFromPile', g.drawnId === 201 && g.drawnFromPile === true);
  check('(b) pile-drawn card CANNOT be re-discarded without a duplicate', doDiscard(g, 0, 201) === false);
  check('(b) refused card stays in hand', g.seats[0].hand.some(c => c.id === 201));
}

/* ============ (c) Pile-drawn card CAN be discarded holding the duplicate ============ */
{
  const hand = fillerHand(100);
  hand.push(C(301, 9, 's')); // the other copy of the 9 of spades
  const g = makeGame(hand);
  const pileTop = C(201, 9, 's');
  g.discardPile = [pileTop];
  g.liveDiscardId = 201; // the pile top is the live discard
  beginTurn(g, 0, {});
  applyDraw(g, 0, 'discard');
  check('(c) pile-drawn card CAN be discarded when the duplicate is held', doDiscard(g, 0, 201) === true);
  check('(c) the duplicate copy remains in hand', g.seats[0].hand.some(c => c.id === 301));
}

/* ============ (d) MINE!-taken card cannot be re-discarded ============ */
{
  const g = makeGame(fillerHand(100));
  const mineCard = C(202, 5, 'd');
  g.phase = 'window';
  g.window = { card: mineCard, discarder: 3, nextSeat: 0, knocks: new Map(), resolved: false, endsAt: Date.now() + 5000 };
  resolveMine(g, 0);
  check('(d) MINE! starts the turn in act stage with the card drawn', g.stage === 'act' && g.drawnId === 202);
  check('(d) MINE! card is flagged as a pile pickup', g.drawnFromPile === true);
  check('(d) MINE!-taken card CANNOT be re-discarded', doDiscard(g, 0, 202) === false);
}

/* ============ (e) Flip-knock card cannot be re-discarded ============ */
{
  const g = makeGame(fillerHand(100));
  const flip = C(203, 12, 'c');
  g.phase = 'flip';
  g.flipCard = flip;
  flipKnock(g, 0);
  check('(e) flip knock flags the card as a pile pickup', g.drawnId === 203 && g.drawnFromPile === true);
  check('(e) flip-knock card CANNOT be re-discarded', doDiscard(g, 0, 203) === false);
}

/* ============ (f) Flip card taken as the draw is also a pile pickup ============ */
{
  const g = makeGame(fillerHand(100));
  const flip = C(204, 12, 'c');
  g.discardPile = [flip]; // the flip card seeds the discard pile
  beginTurn(g, 0, { canTakeFlip: flip });
  check('(f) flip draw succeeds', applyDraw(g, 0, 'flip') === true);
  check('(f) flip draw is flagged as a pile pickup', g.drawnFromPile === true);
  check('(f) flip-drawn card CANNOT be re-discarded', doDiscard(g, 0, 204) === false);
}

/* ============ (g) beginTurn resets the flag with drawnId ============ */
{
  const g = makeGame(fillerHand(100));
  beginTurn(g, 0, { drawnId: 555, drawnFromPile: true });
  check('(g) beginTurn honors an explicit pile pickup', g.drawnId === 555 && g.drawnFromPile === true && g.stage === 'act');
  beginTurn(g, 0, {});
  check('(g) a fresh turn starts clean', g.drawnId === null && g.drawnFromPile === false && g.stage === 'draw');
  beginTurn(g, 0, { mustDeck: true });
  check('(g) a must-deck turn (knock winner just acted) starts clean', g.drawnId === null && g.drawnFromPile === false);
}

/* ============ (h) Bots follow the same rule ============ */
{
  const ace = C(401, 1, 's'), two = C(402, 2, 'c');
  const g = makeGame([]);
  g.seats[1] = makeSeat([ace, two]);
  g.seats[1].down = true; // down bot: no grouping search, pure discard choice
  g.turn = 1; g.phase = 'turn'; g.stage = 'act';
  g.drawnId = 401; g.drawnFromPile = false;
  check('(h) bot MAY discard a card it drew from the deck', chooseBotDiscard(g, 1).id === 401);
  g.drawnFromPile = true;
  check('(h) bot may NOT re-discard a pile pickup without a duplicate', chooseBotDiscard(g, 1).id === 402);
}

/* ============ (i) Snapshot round-trip preserves the flag (tutorial undo) ============ */
{
  const g = makeGame(fillerHand(100));
  const pileTop = C(201, 9, 's');
  g.discardPile = [pileTop];
  g.liveDiscardId = 201; // the pile top is the live discard
  beginTurn(g, 0, {});
  applyDraw(g, 0, 'discard');
  snapshotGame(g);
  g.drawnFromPile = false; g.drawnId = null; // clobber, as a later action would
  check('(i) restoreSnapshot succeeds', restoreSnapshot(g) === true);
  check('(i) snapshot restores drawnId + drawnFromPile', g.drawnId === 201 && g.drawnFromPile === true);
  check('(i) the restored pile pickup still cannot be re-discarded', doDiscard(g, 0, 201) === false);
}

/* ============ (j) LAST DISCARDED / FLIP readout: kind + taker ============ */
{
  // (j1) the flip populates the readout immediately, labelled as the flip
  const g = makeGame(fillerHand(100));
  g.deck = [C(901, 3, 'h'), C(902, 8, 'c')]; // pop() flips the 8 of clubs
  doFlip(g);
  check('(j1) flip shows in the readout as kind=flip with no taker',
    g.phase === 'flip' && g.lastDiscard && g.lastDiscard.id === 902 && g.lastDiscardKind === 'flip' && g.lastDiscardTaker === null && g.flipId === 902);
  // (j2) the flip-race winner is credited as the taker. doFlip arms the
  // reveal beat (Item 6 pacing); this harness's later() is a no-op, so
  // stage the beat as elapsed — the knock lands after it, as in play.
  g.flipBeat = false;
  flipKnock(g, 2);
  check('(j2) flip-knock winner is the readout taker', g.lastDiscardTaker === 2 && g.lastDiscardKind === 'flip');
}
{
  // (j3) first player takes the flip as their draw -> taker credited
  const g = makeGame(fillerHand(100));
  const flip = C(204, 12, 'c');
  g.discardPile = [flip];
  g.lastDiscard = flip; g.lastDiscardKind = 'flip'; g.flipId = flip.id;
  beginTurn(g, 0, { canTakeFlip: flip });
  applyDraw(g, 0, 'flip');
  check('(j3) flip taken as the draw credits the taker', g.lastDiscardTaker === 0 && g.lastDiscardKind === 'flip');
}
{
  // (j4) a LATER plain discard-draw takes the flip while it is still the
  // pile top / readout card -> taker credited, kind stays flip
  const g = makeGame(fillerHand(100));
  const flip = C(205, 6, 'h');
  g.discardPile = [flip];
  g.lastDiscard = flip; g.lastDiscardKind = 'flip'; g.flipId = flip.id;
  g.liveDiscardId = flip.id; // an uncovered flip is still the live pile card
  beginTurn(g, 1, {});
  check('(j4) later discard-draw of the shown flip succeeds', applyDraw(g, 1, 'discard') === true);
  check('(j4) taker credited and kind stays flip', g.lastDiscardTaker === 1 && g.lastDiscardKind === 'flip' && g.lastDiscard.id === 205);
}
{
  // (j5) a normal discard switches the readout; its draw-take credits the taker
  const g = makeGame(fillerHand(100));
  g.lastDiscard = C(206, 12, 'c'); g.lastDiscardKind = 'flip'; g.lastDiscardTaker = 3; g.flipId = 206;
  beginTurn(g, 0, { drawnId: 999, drawnFromPile: false });
  const xId = g.seats[0].hand[0].id;
  check('(j5) first real discard lands', doDiscard(g, 0, xId) === true);
  check('(j5) readout switches to the discard, taker cleared',
    g.lastDiscard.id === xId && g.lastDiscardKind === 'discard' && g.lastDiscardTaker === null);
  g.phase = 'turn'; g.window = null; // window passed with no claims
  beginTurn(g, 1, {});
  check('(j5) next player draws the shown discard', applyDraw(g, 1, 'discard') === true);
  check('(j5) draw-take credits the taker', g.lastDiscardTaker === 1 && g.lastDiscardKind === 'discard');
  // (j6) the next discard after a take clears the taker again
  g.phase = 'turn';
  beginTurn(g, 1, { drawnId: 998, drawnFromPile: false });
  const yId = g.seats[1].hand[0].id;
  doDiscard(g, 1, yId);
  check('(j6) a new discard clears the taker', g.lastDiscard.id === yId && g.lastDiscardTaker === null && g.lastDiscardKind === 'discard');
}
{
  // (j7) MINE! take credits the taker
  const g = makeGame(fillerHand(100));
  const mineCard = C(202, 5, 'd');
  g.lastDiscard = mineCard; g.lastDiscardKind = 'discard';
  g.discardPile = [mineCard];
  g.phase = 'window';
  g.window = { card: mineCard, discarder: 3, nextSeat: 0, knocks: new Map(), resolved: false, endsAt: Date.now() + 5000 };
  resolveMine(g, 0);
  check('(j7) MINE! take credits the taker', g.lastDiscardTaker === 0);
}
{
  // (j8) knock winner credits the taker
  const g = makeGame(fillerHand(100));
  g.seats[3].hand = fillerHand(300);
  const stolen = C(207, 10, 'd');
  g.lastDiscard = stolen; g.lastDiscardKind = 'discard';
  g.deck = [C(208, 4, 'h')]; // penalty card for the winner
  g.phase = 'window';
  g.window = { card: stolen, discarder: 0, nextSeat: 1, knocks: new Map([[3, Date.now()]]), resolved: false, endsAt: Date.now() + 5000 };
  resolveWindow(g);
  check('(j8) knock winner is credited as the taker', g.lastDiscardTaker === 3 && g.seats[3].hand.some(c => c.id === 207));
}
{
  // (j9) snapshot round-trip carries kind + taker + flipId
  const g = makeGame(fillerHand(100));
  const flip = C(205, 6, 'h');
  g.discardPile = [flip];
  g.lastDiscard = flip; g.lastDiscardKind = 'flip'; g.flipId = flip.id; g.lastDiscardTaker = 1;
  g.phase = 'turn'; g.turn = 1; g.stage = 'act';
  snapshotGame(g);
  g.lastDiscardTaker = null; g.lastDiscardKind = null; g.flipId = null;
  check('(j9) restore succeeds', restoreSnapshot(g) === true);
  check('(j9) snapshot restores kind + taker + flipId', g.lastDiscardKind === 'flip' && g.lastDiscardTaker === 1 && g.flipId === 205);
}

/* ============ Source assertions ============ */
check('newGame initializes drawnFromPile:false', serverSrc.includes('drawnId: null, drawnFromPile: false'));
check('applyDraw derives the flag from the source', fnBody(serverSrc, 'function applyDraw', 'applyDraw').includes("game.drawnFromPile = source !== 'deck';"));
check('flipKnock passes drawnFromPile:true', fnBody(serverSrc, 'function flipKnock', 'flipKnock').includes('drawnFromPile: true'));
check('resolveMine passes drawnFromPile:true', fnBody(serverSrc, 'function resolveMine', 'resolveMine').includes('drawnFromPile: true'));
check('beginTurn resets the flag from opts', fnBody(serverSrc, 'function beginTurn', 'beginTurn').includes('game.drawnFromPile = !!opts.drawnFromPile;'));
check('doDiscard guards on the flag', fnBody(serverSrc, 'function doDiscard', 'doDiscard').includes('if (game.drawnFromPile && game.drawnId === cardId)'));
check('chooseBotDiscard guards on the flag (via the shared botDiscardLegal helper)',
  fnBody(serverSrc, 'function botDiscardLegal', 'botDiscardLegal').includes('if (game.drawnFromPile && game.drawnId === card.id)') &&
  fnBody(serverSrc, 'function chooseBotDiscard', 'chooseBotDiscard').includes('botDiscardLegal(game, s, c)'));
check('snapshot persists the flag', fnBody(serverSrc, 'function snapshotGame', 'snapshotGame').includes('drawnFromPile: game.drawnFromPile'));
check('restore restores the flag', fnBody(serverSrc, 'function restoreSnapshot', 'restoreSnapshot').includes('drawnFromPile: !!d.drawnFromPile'));
{
  // Knock-steal invariant: the winner pockets the card + a penalty card, but
  // the turn passes to nextSeat via beginTurn with NO drawnId — so a stolen
  // card can never be the winner's drawnId on their own later turn.
  const rw = fnBody(serverSrc, 'function resolveWindow', 'resolveWindow');
  check('knock winner never gets a drawnId (turn passes to nextSeat)', rw.includes('beginTurn(game, w.nextSeat') && !rw.includes('drawnId'));
}

/* ============ Readout (kind + taker) source assertions ============ */
check('doFlip populates the readout as the flip', fnBody(serverSrc, 'function doFlip', 'doFlip').includes("game.lastDiscardKind = 'flip'") && fnBody(serverSrc, 'function doFlip', 'doFlip').includes('game.lastDiscard = game.flipCard'));
check('flip timeout keeps the flip in the readout (no nulling)', !fnBody(serverSrc, 'function doFlip', 'doFlip').includes('game.lastDiscard = null'));
check('flipKnock credits the taker', fnBody(serverSrc, 'function flipKnock', 'flipKnock').includes('game.lastDiscardTaker = seatIdx'));
check('resolveMine credits the taker', fnBody(serverSrc, 'function resolveMine', 'resolveMine').includes('game.lastDiscardTaker = seatIdx'));
check('resolveWindow credits the knock winner as taker', fnBody(serverSrc, 'function resolveWindow', 'resolveWindow').includes('game.lastDiscardTaker = winner'));
check('applyDraw flip take credits the taker', fnBody(serverSrc, 'function applyDraw', 'applyDraw').includes('game.lastDiscardTaker = seatIdx'));
check('doDiscard switches the readout and clears the taker',
  fnBody(serverSrc, 'function doDiscard', 'doDiscard').includes("game.lastDiscardKind = 'discard'") && fnBody(serverSrc, 'function doDiscard', 'doDiscard').includes('game.lastDiscardTaker = null'));
check('startRound resets the readout fields', fnBody(serverSrc, 'function startRound', 'startRound').includes('game.lastDiscardTaker = null') && fnBody(serverSrc, 'function startRound', 'startRound').includes('game.lastDiscardKind = null'));
check('view exposes kind + taker name next to lastDiscard',
  serverSrc.includes('lastDiscardKind: game.lastDiscardKind || null') && serverSrc.includes('lastDiscardTaker: game.lastDiscardTaker != null'));
check('snapshot carries the readout fields', fnBody(serverSrc, 'function snapshotGame', 'snapshotGame').includes('lastDiscardTaker: game.lastDiscardTaker') && fnBody(serverSrc, 'function snapshotGame', 'snapshotGame').includes('lastDiscardKind: game.lastDiscardKind'));
check('client renders the FLIP CARD label switch', html.includes("g.lastDiscardKind === 'flip' ? 'FLIP CARD' : 'LAST DISCARDED'"));
check('client renders the Taken-by line', html.includes("g.lastDiscardTaker ? 'Taken by ' + g.lastDiscardTaker : ''") && html.includes('id="lastdiscby"') && html.includes('id="lastdisclab"'));

/* ============ Layout FIX A — frost-band clearance ============ */
{
  const m = html.match(/\.screen\{[^}]*\}/);
  check('FIX A: .screen padding-top clears the frost band (62px + safe-area)', !!m && m[0].includes('padding:calc(62px + env(safe-area-inset-top, 0px))'), m ? m[0].slice(0, 120) : 'no .screen rule');
  check('FIX A: scores .above topbar behavior untouched', html.includes('#topbar.above{position:relative; z-index:110;}'));
}

/* ============ Layout FIX B — status takes real flow space ============ */
{
  const m = html.match(/#status\{[^}]*\}/);
  check('FIX B: #status rule found', !!m);
  if (m) {
    check('FIX B: #status reserves two lines (min-height:42px)', m[0].includes('min-height:42px'));
    check('FIX B: #status has a bottom margin', /margin-bottom:\s*6px/.test(m[0]));
    check('FIX B: #status cannot be flex-squeezed (flex:none)', m[0].includes('flex:none'));
  }
  const order = ['id="status"', 'id="midrow"'].map(s => html.indexOf(s));
  check('FIX B: status sits directly above the deck/discard row in flow', order[0] > 0 && order[1] > order[0]);
}

check('client marker bumped', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL PASS');
process.exit(failures ? 1 : 0);
