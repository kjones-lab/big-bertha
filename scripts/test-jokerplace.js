#!/usr/bin/env node
/* Automated checks for JOKER PLACEMENT CHOICE: when a pile play frees
   a run's joker, the REPLACER picks its new home (an end slot, carried
   as jokerNewAs). The server validates the choice against the pile as
   it stands at that step: a supplied choice outside the legal set is
   rejected, an unchosen play with two legal homes is rejected, and an
   unchosen play with exactly one legal home (ace-bounded) is placed
   there. Bots name their choice explicitly. Exercises the REAL
   pilePlaysFor/applyPilePlay/applyPilePlays/allPlaysFor/botPilePlays
   extracted from server.js.
   Run: node scripts/test-jokerplace.js  (exit 1 on any failure) */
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
function fnBody(src, sig, label) {
  const b = src.indexOf(sig);
  if (b < 0) { console.error('FAIL: ' + label + ' not found'); process.exit(1); }
  const next = src.indexOf('\nfunction ', b + sig.length);
  return src.slice(b, next < 0 ? undefined : next);
}

let discardPhaseCalls = 0;
const prelude = `
  function broadcastRoom() {}
  function later(g, ms, fn) { fn(); }
  const R = (a, b) => a;
  function seatBotControlled() { return true; }
  function botDiscardPhase() { discardPhaseCalls++; }
  function endRound() {}
  function boardPiles(game) { const piles = []; game.seats.forEach((s, i) => (s.piles || []).forEach(p => piles.push({ ...p, owner: i }))); return piles; }
  function cardPoints(c) { if (c.joker) return 50; if (c.rank === 1) return 20; if (c.rank >= 11) return 10; return c.rank; }
`;
const fns = ['function pilePlaysFor', 'function pileView', 'function findPile', 'function applyPilePlay', 'function applyPilePlays', 'function allPlaysFor', 'function botPlayValue', 'function rankBotPlays', 'function botPilePlays']
  .map(sig => fnBody(serverSrc, sig, sig)).join('\n');
const api = new Function('discardPhaseCalls', prelude + fns + `
  return { applyPilePlay, applyPilePlays, allPlaysFor, botPilePlays, discardCalls: () => discardPhaseCalls };
`)(0);
const { applyPilePlay, applyPilePlays, allPlaysFor, botPilePlays } = api;

/* ============ Fixtures ============ */
const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
let pileIdSeq = 7000;
function runPile(suit, entries) { // entries: [{card, as, moves}]
  return { id: pileIdSeq++, type: 'run', suit, entries: entries.map(e => ({ card: e.card, as: e.as, moves: e.moves || 0 })) };
}
function makeSeat(hand, down) {
  return { hand, down: !!down, piles: [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: false, connected: true, quit: false };
}
function makeGame(seat0Hand) {
  const seats = [makeSeat(seat0Hand, true), makeSeat([], true), makeSeat([], true), makeSeat([], true)];
  const game = {
    room: null, mode: 'multi', round: 7, dealer: 3, phase: 'turn',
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
const jokerOf = pile => pile.entries.find(e => e.card.joker);
/* The user's exact example: spade run 6-7-Joker(as 8)-9-10, seat 0 holds the natural 8♠ */
function userExample() {
  const g = makeGame([C(1, 8, 's'), C(2, 13, 'd')]);
  const jokerCard = C(70, 0, 'j', true);
  const run = runPile('s', [
    { card: C(60, 6, 's'), as: 6 }, { card: C(61, 7, 's'), as: 7 }, { card: jokerCard, as: 8 },
    { card: C(62, 9, 's'), as: 9 }, { card: C(63, 10, 's'), as: 10 },
  ]);
  g.seats[1].piles = [run];
  return { g, run };
}

/* ============ (a) the legal set for the user's example ============ */
{
  const { g, run } = userExample();
  const rep = allPlaysFor(g, 0).find(p => p.kind === 'run-replace');
  check('(a) the replace offers exactly the two ends: 5 (low) and 11=J (high)',
    !!rep && rep.jokerNewAsOptions.join(',') === '5,11', rep && rep.jokerNewAsOptions.join(','));
  check('(a) the run starts as 6,7,8(joker),9,10', runAs(run) === '6,7,8,9,10');
}

/* ============ (b) placement LOW: joker becomes the 5 ============ */
{
  const { g, run } = userExample();
  const ok = applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70, jokerNewAs: 5 });
  check('(b) play with jokerNewAs 5 succeeds', ok === true);
  check('(b) run is now 5..10', runAs(run) === '5,6,7,8,9,10', runAs(run));
  const j = jokerOf(run);
  check('(b) joker sits at the low end as the 5, one move used', !!j && j.as === 5 && j.moves === 1);
  check('(b) the natural 8♠ took the freed slot', run.entries.find(e => e.as === 8).card.id === 1);
  check('(b) one play consumed, card left the hand', g.playsLeft === 2 && handIds(g.seats[0]) === '2');
}

/* ============ (c) placement HIGH: joker becomes the Jack ============ */
{
  const { g, run } = userExample();
  const ok = applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70, jokerNewAs: 11 });
  check('(c) play with jokerNewAs 11 (the Jack) succeeds', ok === true);
  check('(c) run is now 6..11', runAs(run) === '6,7,8,9,10,11', runAs(run));
  const j = jokerOf(run);
  check('(c) joker sits at the high end as the Jack, one move used', !!j && j.as === 11 && j.moves === 1);
}

/* ============ (d) NO placement with two legal homes: rejected, untouched ============ */
{
  const { g, run } = userExample();
  const ok = applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70 });
  check('(d) unchosen two-way replace is rejected', ok === false);
  check('(d) state unchanged: run, hand, playsLeft, joker moves',
    runAs(run) === '6,7,8,9,10' && handIds(g.seats[0]) === '1,2' && g.playsLeft === 3 && jokerOf(run).moves === 0);
}

/* ============ (e) placements outside the legal set: rejected ============ */
{
  for (const bad of [8, 7, 12, 4]) {
    const { g, run } = userExample();
    const ok = applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70, jokerNewAs: bad });
    check('(e) jokerNewAs ' + bad + ' (not an end slot) is rejected with state unchanged',
      ok === false && runAs(run) === '6,7,8,9,10' && handIds(g.seats[0]) === '1,2' && g.playsLeft === 3);
  }
}

/* ============ (f) ace-low bound: one legal home, unchosen play auto-places ============ */
function aceLowRun() {
  const g = makeGame([C(1, 3, 's'), C(2, 13, 'd')]);
  const jokerCard = C(70, 0, 'j', true);
  const run = runPile('s', [
    { card: C(60, 1, 's'), as: 1 }, { card: C(61, 2, 's'), as: 2 },
    { card: jokerCard, as: 3 }, { card: C(62, 4, 's'), as: 4 },
  ]);
  g.seats[1].piles = [run];
  return { g, run };
}
{
  const { g, run } = aceLowRun();
  const rep = allPlaysFor(g, 0).find(p => p.kind === 'run-replace');
  check('(f) A-2-Jk(3)-4 offers only the high end (5) — nothing below an ace-low end',
    !!rep && rep.jokerNewAsOptions.join(',') === '5', rep && rep.jokerNewAsOptions.join(','));
  const ok = applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70 });
  check('(f) unchosen play succeeds: the single legal home is forced', ok === true);
  const j = jokerOf(run);
  check('(f) joker auto-placed as the 5, one move used', !!j && j.as === 5 && j.moves === 1 && runAs(run) === '1,2,3,4,5', runAs(run));
}
{
  const { g, run } = aceLowRun();
  check('(f) a "low" placement under the ace (0) is rejected',
    applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70, jokerNewAs: 0 }) === false &&
    runAs(run) === '1,2,3,4' && handIds(g.seats[0]) === '1,2');
}

/* ============ (g) ace-high bound: nothing above a Q-K-A end ============ */
{
  const g = makeGame([C(1, 13, 's'), C(2, 5, 'd')]);
  const jokerCard = C(70, 0, 'j', true);
  const run = runPile('s', [
    { card: C(60, 11, 's'), as: 11 }, { card: C(61, 12, 's'), as: 12 },
    { card: jokerCard, as: 13 }, { card: C(62, 1, 's'), as: 14 },
  ]);
  g.seats[1].piles = [run];
  const rep = allPlaysFor(g, 0).find(p => p.kind === 'run-replace');
  check('(g) J-Q-Jk(K)-A offers only the low end (10) — nothing above an ace-high end',
    !!rep && rep.jokerNewAsOptions.join(',') === '10', rep && rep.jokerNewAsOptions.join(','));
  check('(g) unchosen play auto-places at 10',
    applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70 }) === true &&
    jokerOf(run).as === 10 && jokerOf(run).moves === 1);
}

/* ============ (h) a LOCKED joker still cannot be replaced ============ */
{
  const g = makeGame([C(1, 8, 's'), C(2, 13, 'd')]);
  const jokerCard = C(70, 0, 'j', true);
  const run = runPile('s', [
    { card: C(60, 6, 's'), as: 6 }, { card: C(61, 7, 's'), as: 7 },
    { card: jokerCard, as: 8, moves: 3 }, { card: C(62, 9, 's'), as: 9 },
  ]);
  g.seats[1].piles = [run];
  check('(h) no replace play is offered against a locked joker', !allPlaysFor(g, 0).some(p => p.kind === 'run-replace'));
  check('(h) a submitted replace of a locked joker is rejected',
    applyPilePlay(g, 0, { cardId: 1, pileId: run.id, kind: 'run-replace', jokerId: 70, jokerNewAs: 5 }) === false &&
    runAs(run) === '6,7,8,9' && handIds(g.seats[0]) === '1,2');
}

/* ============ (i) batch: a freeing play without its placement sinks the whole batch ============ */
function batchFixture() {
  const g = makeGame([C(1, 8, 's'), C(2, 5, 'h'), C(3, 13, 'd')]);
  const jokerCard = C(70, 0, 'j', true);
  const sRun = runPile('s', [
    { card: C(60, 6, 's'), as: 6 }, { card: C(61, 7, 's'), as: 7 }, { card: jokerCard, as: 8 },
    { card: C(62, 9, 's'), as: 9 }, { card: C(63, 10, 's'), as: 10 },
  ]);
  const hRun = runPile('h', [6, 7, 8, 9].map((r, i) => ({ card: C(80 + i, r, 'h'), as: r })));
  g.seats[1].piles = [sRun, hRun];
  return { g, sRun, hRun };
}
{
  const { g, sRun, hRun } = batchFixture();
  const ok = applyPilePlays(g, 0, [
    { cardId: 2, pileId: hRun.id, kind: 'run-extend', as: 5 },                    // legal on its own
    { cardId: 1, pileId: sRun.id, kind: 'run-replace', jokerId: 70 },             // no placement: illegal
  ]);
  check('(i) batch with an unchosen two-way replace is refused', ok === false);
  check('(i) the whole batch rolled back: both runs, hand, playsLeft untouched',
    runAs(hRun) === '6,7,8,9' && runAs(sRun) === '6,7,8,9,10' && handIds(g.seats[0]) === '1,2,3' && g.playsLeft === 3);
}
{
  const { g, sRun, hRun } = batchFixture();
  const ok = applyPilePlays(g, 0, [
    { cardId: 2, pileId: hRun.id, kind: 'run-extend', as: 5 },
    { cardId: 1, pileId: sRun.id, kind: 'run-replace', jokerId: 70, jokerNewAs: 11 },
  ]);
  check('(i) the same batch WITH its placement succeeds', ok === true);
  check('(i) joker landed as the Jack with a move used; the extend landed too',
    jokerOf(sRun).as === 11 && jokerOf(sRun).moves === 1 && runAs(hRun) === '5,6,7,8,9' && g.playsLeft === 1);
}

/* ============ (j) a bot freeing a joker completes the play legally ============ */
{
  const { g, run } = userExample();
  g.seats[0].hand = [C(1, 8, 's'), C(2, 2, 'd'), C(3, 3, 'c')]; // the 8♠ is the bot's only (and highest-point) play
  botPilePlays(g, 0, 0);
  const j = jokerOf(run);
  check('(j) the bot\'s replace landed: run is 5..10 with the joker home',
    runAs(run) === '5,6,7,8,9,10' && !!j && j.moves === 1, runAs(run));
  check('(j) the bot chose the first legal end (the low end, as the 5)', !!j && j.as === 5);
  check('(j) the natural 8♠ left the bot\'s hand and a play was consumed',
    handIds(g.seats[0]) === '2,3' && g.playsLeft === 2);
  check('(j) the bot moved on to its discard phase afterwards', api.discardCalls() >= 1);
}

/* ============ Source assertions ============ */
const applyBody = fnBody(serverSrc, 'function applyPilePlay', 'applyPilePlay');
check('the silent auto-place fallback is gone from applyPilePlay', !applyBody.includes('match.jokerNewAsOptions[0]'));
check('placement is settled before the hand mutates',
  applyBody.indexOf('jokerDest') > -1 && applyBody.indexOf('jokerDest') < applyBody.indexOf('s.hand.splice'));
check('bot path names the freed joker\'s home explicitly',
  fnBody(serverSrc, 'function botPilePlays', 'botPilePlays').includes('play.jokerNewAs = play.jokerNewAsOptions[0];'));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
