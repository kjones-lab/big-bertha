#!/usr/bin/env node
/* Automated checks for the BOT JOKER-DISCARD RULE (Item 2): bots were
   throwing jokers away casually; in this game a joker discard is a
   last-ditch desperation move only. Exercises the REAL chooseBotDiscard
   (plus botDiscardLegal / botJokerUsable / botGiftTo) extracted from
   server.js:
   - normal play NEVER discards a joker — the chooser picks among
     non-jokers regardless of the joker's 50 points or deadness,
     including staged hands where the PRE-FIX algorithm demonstrably
     shed the joker (verified against an inline copy of the old code);
   - Exception A (forced): the joker is discarded when it is the only
     legal discard (alone in hand, or every non-joker blocked by the
     no-re-discard rule for this turn's pile pickup);
   - Exception B (desperation): fires only when the joker is unusable
     this turn AND an opponent is down with <= 2 cards AND every legal
     non-joker discard is a direct gift to that opponent — and does NOT
     fire when a safe (non-gift) discard exists, when the joker is
     usable, or when nobody is about to go out;
   - a randomized soak over thousands of simulated bot turns asserts
     zero joker discards outside the two exceptions.
   Run: node scripts/test-botdiscard.js  (exit 1 on any failure) */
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

/* ---- extract the real engine + bot AI (everything from the cards
   section up to botTakeTurn, with IO/store stubbed) ---- */
const b = serverSrc.indexOf('/* ---------------- Cards & rules engine');
const e = serverSrc.indexOf('function botTakeTurn');
if (b < 0 || e < 0 || e <= b) { console.error('FAIL: extraction markers not found'); process.exit(1); }
const storeStub = { accounts: {} };
const api = new Function('crypto', 'store', 'saveStore', 'broadcastRoom', 'send',
  serverSrc.slice(b, e) + '\nreturn { chooseBotDiscard, botDiscardLegal, botJokerUsable, botGiftTo, cardsInAnyGroup, chooseBotGrouping };')(
  require('crypto'), storeStub, () => {}, () => {}, () => {});
const { chooseBotDiscard, botDiscardLegal, botJokerUsable, botGiftTo } = api;

/* ---- the PRE-FIX chooser, copied verbatim, to prove the staged
   "previously shed" fixtures really did shed the joker before ---- */
function oldChooseBotDiscard(game, seatIdx, deps) {
  const { interestOf, chooseBotGrouping, cardsInAnyGroup, boardPiles, pilePlaysFor, pileView, cardPoints, currentContract } = deps;
  const s = game.seats[seatIdx];
  const leftSeat = game.seats[(seatIdx + 1) % 4];
  const leftInterest = interestOf(game, (seatIdx + 1) % 4);
  const grouping = !s.down ? chooseBotGrouping(game, seatIdx) : null;
  const keepIds = new Set();
  if (grouping) grouping.forEach(g => g.cards.forEach(c => keepIds.add(c.id)));
  if (!s.down) cardsInAnyGroup(s.hand, currentContract(game)).forEach(id => keepIds.add(id));
  let best = null, bestScore = 1e9;
  for (const card of s.hand) {
    if (game.drawnFromPile && game.drawnId === card.id) {
      const dup = s.hand.some(c => c.id !== card.id && !c.joker && !card.joker && c.rank === card.rank && c.suit === card.suit) || (card.joker && s.hand.some(c => c.id !== card.id && c.joker));
      if (!dup) continue;
    }
    let keep = 0;
    if (keepIds.has(card.id)) keep += 6;
    if (card.joker) keep += 7;
    if (!card.joker && s.hand.some(c => c.id !== card.id && !c.joker && c.rank === card.rank)) keep += 3;
    if (!card.joker && s.hand.some(c => c.id !== card.id && !c.joker && c.suit === card.suit && Math.abs(c.rank - card.rank) <= 2 && c.rank !== card.rank)) keep += s.hand.length > 14 ? 1.2 : 2.5;
    if (s.down) { const piles = boardPiles(game); if (piles.some(p => pilePlaysFor(card, pileView(p)).length)) keep += 5; }
    let gift = 0;
    if (!card.joker) {
      if (leftSeat.down) { const piles = boardPiles(game); if (piles.some(p => pilePlaysFor(card, pileView(p)).length)) gift += 4; }
      if (leftInterest.some(it => !it.joker && (it.rank === card.rank || (it.suit === card.suit && Math.abs(it.rank - card.rank) <= 2)))) gift += 3;
    }
    const score = keep + gift - cardPoints(card) / 8;
    if (score < bestScore) { bestScore = score; best = card; }
  }
  return best || s.hand[0];
}
// deps for the old-code copy: pull the same real helpers out of a second extraction
const depsApi = new Function('crypto', 'store', 'saveStore', 'broadcastRoom', 'send',
  serverSrc.slice(b, e) + '\nreturn { interestOf, chooseBotGrouping, cardsInAnyGroup, boardPiles, pilePlaysFor, pileView, cardPoints, currentContract };')(
  require('crypto'), storeStub, () => {}, () => {}, () => {});

/* ---- fixtures ---- */
const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
const JK = id => ({ id, rank: 0, suit: 'j', joker: true });
function mkSeat(hand, down, piles) {
  return { hand: hand || [], down: !!down, piles: piles || [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: true, connected: true, quit: false };
}
function mkGame(botHand, round, over) {
  const seats = [mkSeat(botHand, false), mkSeat([], false), mkSeat([], false), mkSeat([], false)];
  const game = Object.assign({
    mode: 'multi', round: round || 1, dealer: 3, phase: 'turn', turn: 0, stage: 'act',
    seats, deck: [], discardPile: [], drawnId: null, drawnFromPile: false, mustDeck: false,
    playsLeft: 0, laidThisTurn: false, track: { takes: {}, knockInterest: {}, discards: [] },
  }, over || {});
  return game;
}
function setPile(id, rank, cards) { return { id, type: 'set', rank, entries: cards.map(c => ({ card: c, as: rank, moves: 0 })) }; }

/* ============ (a) previously-shed #1: three pairs beat the joker under the old scoring ============ */
{
  // Round 4 (3 sets of 3): K/Q/9 pairs are all set material with the
  // joker, so under the old scoring every pair card (keep 6+3, minus
  // 10/8) scored HIGHER than the joker (keep 6+7, minus 50/8) — and the
  // old code threw the joker away mid-round with nobody close to out.
  const hand = [JK(1), C(2, 13, 's'), C(3, 13, 'h'), C(4, 12, 's'), C(5, 12, 'h'), C(6, 9, 's'), C(7, 9, 'h')];
  const g = mkGame(hand, 4);
  const oldPick = oldChooseBotDiscard(g, 0, depsApi);
  check('(a) fixture really was a joker-shed under the OLD code', oldPick && oldPick.joker === true, 'old picked ' + (oldPick && oldPick.id));
  const pick = chooseBotDiscard(g, 0);
  check('(a) NEW code keeps the joker (discards a pair card)', !!pick && !pick.joker, 'picked id=' + (pick && pick.id));
}

/* ============ (b) previously-shed #2: down bot, joker vs two playable 2s ============ */
{
  // Round 5: the bot is down; a set of 2s is on the board. Both 2s in
  // hand play on it (keep 5) and pair up (keep 3); the joker also
  // set-adds (keep 5+7) but its 50 points dragged its old score lowest.
  const hand = [JK(1), C(2, 2, 'c'), C(3, 2, 'd')];
  const g = mkGame(hand, 5);
  g.seats[0].down = true;
  g.seats[1].piles = [setPile(91, 2, [C(50, 2, 's'), C(51, 2, 'h'), C(52, 2, 's')])];
  const oldPick = oldChooseBotDiscard(g, 0, depsApi);
  check('(b) fixture really was a joker-shed under the OLD code', oldPick && oldPick.joker === true, 'old picked ' + (oldPick && oldPick.id));
  const pick = chooseBotDiscard(g, 0);
  check('(b) NEW code keeps the joker (discards a 2)', !!pick && !pick.joker, 'picked id=' + (pick && pick.id));
}

/* ============ (c) joker as the highest-point dead card, mid-round ============ */
{
  // Round 1: joker + a scatter of unrelated low cards, nobody down,
  // nobody close to out. The joker is the highest-point card in hand
  // and completely dead — it still must not be the discard.
  const hand = [JK(1), C(2, 4, 's'), C(3, 6, 'd'), C(4, 8, 'c'), C(5, 10, 'h'), C(6, 3, 'd'), C(7, 7, 's')];
  const g = mkGame(hand, 1);
  const pick = chooseBotDiscard(g, 0);
  check('(c) dead joker mid-round is kept; a cheap dead card goes', !!pick && !pick.joker, 'picked id=' + (pick && pick.id));
}

/* ============ (d) Exception A: forced ============ */
{
  const g1 = mkGame([JK(1)], 3);
  check('(d1) joker alone in hand IS discarded (forced)', chooseBotDiscard(g1, 0).id === 1);
  // the 5♠ was just picked up from the pile and there is no duplicate:
  // it is not a legal discard, so the joker is the only legal one
  const g2 = mkGame([JK(1), C(2, 5, 's')], 3, { drawnFromPile: true, drawnId: 2 });
  check('(d2) only legal discard is the joker (pile pickup blocked) -> joker goes', chooseBotDiscard(g2, 0).id === 1);
  // with the duplicate in hand the 5♠ IS legal again — no force, no joker
  const g3 = mkGame([JK(1), C(2, 5, 's'), C(3, 5, 's')], 3, { drawnFromPile: true, drawnId: 2 });
  const p3 = chooseBotDiscard(g3, 0);
  check('(d3) duplicate makes the pickup discardable -> joker kept', !!p3 && !p3.joker, 'picked id=' + (p3 && p3.id));
}

/* ============ (e) Exception B: desperation ============ */
function threatGame(botHand, over) {
  // seat 1 is DOWN with 2 cards left and holds a set of Ks and a set of Qs
  const g = mkGame(botHand, 2, over);
  g.seats[1] = mkSeat([C(70, 4, 'c'), C(71, 6, 'h')], true, [
    setPile(92, 13, [C(60, 13, 's'), C(61, 13, 'h'), C(62, 13, 'd')]),
    setPile(93, 12, [C(63, 12, 's'), C(64, 12, 'h'), C(65, 12, 'c')]),
  ]);
  g.seats[2] = mkSeat(Array.from({ length: 11 }, (_, i) => C(100 + i, 3, 'c')), false);
  g.seats[3] = mkSeat(Array.from({ length: 11 }, (_, i) => C(120 + i, 4, 'd')), false);
  return g;
}
{
  const g = threatGame([JK(1), C(2, 13, 's'), C(3, 12, 'd')]);
  check('(e) setup: K♠ is a direct gift to the threat', botGiftTo(g, g.seats[0].hand[1], 1) === true);
  check('(e) setup: Q♦ is a direct gift to the threat', botGiftTo(g, g.seats[0].hand[2], 1) === true);
  check('(e) setup: the joker is unusable this turn', botJokerUsable(g, 0, g.seats[0].hand[0]) === false);
  const pick = chooseBotDiscard(g, 0);
  check('(e) DESPERATION fires: the joker is shed rather than gift the round away', !!pick && pick.joker === true, 'picked id=' + (pick && pick.id));
}
{
  // same hand plus a SAFE discard (3♣ plays on neither of the threat's
  // piles): desperation must NOT fire, and the safe card is the discard
  const g = threatGame([JK(1), C(2, 13, 's'), C(3, 12, 'd'), C(4, 3, 'c')]);
  const pick = chooseBotDiscard(g, 0);
  check('(e2) a safe non-gift discard exists -> joker kept, safe card goes', !!pick && pick.id === 4, 'picked id=' + (pick && pick.id));
}
{
  // the joker completes a set of Ks with the pair in hand: usable, so
  // even with every other card a gift, desperation must NOT fire
  const g = threatGame([JK(1), C(2, 13, 's'), C(3, 13, 'h'), C(4, 12, 'd')]);
  check('(e3) setup: joker is usable (completes the K set)', botJokerUsable(g, 0, g.seats[0].hand[0]) === true);
  const pick = chooseBotDiscard(g, 0);
  check('(e3) usable joker -> desperation does not fire', !!pick && !pick.joker, 'picked id=' + (pick && pick.id));
}
{
  // nobody is about to go out (threat holds 5 cards): no desperation
  const g = threatGame([JK(1), C(2, 13, 's'), C(3, 12, 'd')]);
  g.seats[1].hand = [C(70, 4, 'c'), C(71, 6, 'h'), C(72, 8, 's'), C(73, 9, 'd'), C(74, 11, 'c')];
  const pick = chooseBotDiscard(g, 0);
  check('(e4) threat holds 5 cards -> desperation does not fire', !!pick && !pick.joker, 'picked id=' + (pick && pick.id));
}

/* ============ (f) randomized soak ============ */
{
  let seq = 5000;
  const shoe = [];
  for (let d = 0; d < 2; d++) for (const s of ['s', 'h', 'd', 'c']) for (let r = 1; r <= 13; r++) shoe.push({ rank: r, suit: s, joker: false });
  for (let j = 0; j < 4; j++) shoe.push({ rank: 0, suit: 'j', joker: true });
  const rnd = n => Math.floor(Math.random() * n);
  function drawCards(n, used) {
    const out = [];
    while (out.length < n) {
      const c = shoe[rnd(shoe.length)];
      const card = { id: seq++, rank: c.rank, suit: c.suit, joker: c.joker };
      out.push(card);
    }
    return out;
  }
  function randPiles() {
    const piles = [];
    const n = rnd(3);
    for (let i = 0; i < n; i++) {
      if (rnd(2)) {
        const rank = 1 + rnd(13);
        piles.push(setPile(seq++, rank, drawCards(3 + rnd(3))));
      } else {
        const suit = ['s', 'h', 'd', 'c'][rnd(4)];
        const lo = 1 + rnd(8);
        const len = 4 + rnd(4);
        const entries = [];
        for (let v = lo; v < lo + len && v <= 14; v++) entries.push({ card: { id: seq++, rank: v === 14 ? 1 : v, suit, joker: false }, as: v, moves: 0 });
        piles.push({ id: seq++, type: 'run', suit, entries });
      }
    }
    return piles;
  }
  let jokerDiscards = 0, violations = 0, turns = 0;
  for (let iter = 0; iter < 2000; iter++) {
    const round = 1 + rnd(7);
    const botHand = drawCards(3 + rnd(12));
    const g = mkGame(botHand, round);
    g.seats[0].down = rnd(3) === 0;
    if (g.seats[0].down) g.seats[0].piles = randPiles();
    for (let i = 1; i < 4; i++) {
      g.seats[i].down = rnd(3) === 0;
      g.seats[i].hand = drawCards(rnd(14));
      if (g.seats[i].down) g.seats[i].piles = randPiles();
    }
    if (rnd(4) === 0 && botHand.length) { // sometimes a pile pickup constrains the discard
      g.drawnFromPile = true;
      g.drawnId = botHand[rnd(botHand.length)].id;
    }
    const pick = chooseBotDiscard(g, 0);
    turns++;
    if (!pick || !g.seats[0].hand.some(c => c.id === pick.id)) { violations++; console.log('  soak: pick not in hand at iter ' + iter); continue; }
    if (!botDiscardLegal(g, g.seats[0], pick)) { violations++; console.log('  soak: illegal discard at iter ' + iter); continue; }
    if (pick.joker) {
      jokerDiscards++;
      // independently re-derive whether an exception justified it
      const legal = g.seats[0].hand.filter(c => botDiscardLegal(g, g.seats[0], c));
      const nonJokers = legal.filter(c => !c.joker);
      let justified = nonJokers.length === 0; // Exception A
      if (!justified) {
        const threats = [1, 2, 3].filter(i => g.seats[i].down && g.seats[i].hand.length <= 2);
        justified = threats.length > 0 && !botJokerUsable(g, 0, pick)
          && threats.every(t => nonJokers.every(c => botGiftTo(g, c, t))); // Exception B
      }
      if (!justified) { violations++; console.log('  soak: UNJUSTIFIED joker discard at iter ' + iter + ' (round ' + round + ')'); }
    }
  }
  check('(f) soak: ' + turns + ' simulated bot turns, every discard legal and in hand', violations === 0, 'violations=' + violations);
  console.log('  soak: joker discards observed: ' + jokerDiscards + ' / ' + turns + ' turns (all inside the exceptions)');
  check('(f) soak: joker discards are rare (< 2% of turns)', jokerDiscards / turns < 0.02, jokerDiscards + '/' + turns);
}

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
