#!/usr/bin/env node
/* Automated checks for the BOT STRATEGY fixes (Fixes 1-4):
   1. Dead-plan copy accounting — bots count publicly accounted copies
      (own hand + board piles + tracked discards; 8 naturals per rank,
      2 per suit-rank slot in two decks) and stop valuing / protecting
      plans whose completing cards are publicly gone.
   2. Late-round shedding pressure — as the deck runs down or a down
      opponent closes on out, speculative keeps fade and a point-based
      shed pull grows; a full legal grouping stays protected.
   3. Knock discipline — no penalty knock for a 10+ point card on
      speculation alone, unless a live, publicly judgeable denial case
      makes the steal worth it.
   4. Down-bot shedding — pile-playable cards are protected, direct
      gifts to the left player are filtered, everything else sheds
      strictly by points descending; the joker rules are untouched.
   Exercises the REAL functions extracted from server.js.
   Run: node scripts/test-botstrategy.js  (exit 1 on any failure) */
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

/* ---- extract the real engine + bot AI (same slice as test-botdiscard) ---- */
const b = serverSrc.indexOf('/* ---------------- Cards & rules engine');
const e = serverSrc.indexOf('function botTakeTurn');
if (b < 0 || e < 0 || e <= b) { console.error('FAIL: extraction markers not found'); process.exit(1); }
const storeStub = { accounts: {} };
const api = new Function('crypto', 'store', 'saveStore', 'broadcastRoom', 'send',
  serverSrc.slice(b, e) + '\nreturn { chooseBotDiscard, assessClaim, botDesperation, rankBotPlays, botPlayValue, cardUsefulness, accountedNaturals, setPlanLive, runWindowLive, botRoundPressure, threatPressure, chooseDownBotDiscard, botDiscardLegal, botJokerUsable, botGiftTo };')(
  require('crypto'), storeStub, () => {}, () => {}, () => {});
const { chooseBotDiscard, assessClaim, botDesperation, rankBotPlays, botPlayValue, cardUsefulness, accountedNaturals, setPlanLive, botRoundPressure, threatPressure, botDiscardLegal, botJokerUsable, botGiftTo } = api;

/* ---- fixtures ---- */
const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
const JK = id => ({ id, rank: 0, suit: 'j', joker: true });
const REC = (rank, suit) => ({ rank, suit, joker: false }); // a track.discards record
function mkSeat(hand, down, piles) {
  return { hand: hand || [], down: !!down, piles: piles || [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: true, connected: true, quit: false };
}
function filler(n, base) { return Array.from({ length: n }, (_, i) => C(base + i, 2 + (i % 5), 'c')); }
function deckOf(n) { return Array.from({ length: n }, (_, i) => C(9000 + i, 2, 'c')); }
function mkGame(botHand, round, over) {
  const seats = [mkSeat(botHand, false), mkSeat(filler(11, 200), false), mkSeat(filler(11, 300), false), mkSeat(filler(11, 400), false)];
  return Object.assign({
    mode: 'multi', round: round || 1, dealer: 3, phase: 'turn', turn: 0, stage: 'act',
    seats, deck: deckOf(63), discardPile: [], drawnId: null, drawnFromPile: false, mustDeck: false,
    playsLeft: 0, laidThisTurn: false, window: null, track: { takes: {}, knockInterest: {}, discards: [] },
  }, over || {});
}
function setPile(id, rank, cards) { return { id, type: 'set', rank, entries: cards.map(c => ({ card: c, as: rank, moves: 0 })) }; }
function runPile(id, suit, lo, len) {
  const entries = [];
  for (let v = lo; v < lo + len; v++) entries.push({ card: C(id * 100 + v, v === 14 ? 1 : v, suit), as: v, moves: 0 });
  return { id, type: 'run', suit, entries };
}

/* ============ helpers: accounting + pressure units ============ */
{
  const g = mkGame([C(1, 13, 's'), JK(2)], 1);
  g.seats[1].piles = [setPile(91, 13, [C(50, 13, 'h'), C(51, 13, 'd'), JK(52)])]; // the pile joker is NOT a natural King
  g.track.discards = [REC(13, 'c'), REC(13, 's'), REC(4, 'd')];
  const acc = accountedNaturals(g, g.seats[0].hand);
  check('accounting: Kings = hand 1 + pile naturals 2 + discards 2 (pile joker excluded)', acc.byRank.get(13) === 5, 'got ' + acc.byRank.get(13));
  check('accounting: K♠ slot = hand 1 + discard 1', acc.bySlot.get('s:13') === 2, 'got ' + acc.bySlot.get('s:13'));
  check('pressure: full deck, nobody down -> 0', botRoundPressure(mkGame([], 1), 0) === 0);
  const gLow = mkGame([], 1, { deck: deckOf(24) });
  check('pressure: deck 24 -> 0.5', Math.abs(botRoundPressure(gLow, 0) - 0.5) < 1e-9, 'got ' + botRoundPressure(gLow, 0));
  const gMin = mkGame([], 1, { deck: deckOf(8) });
  check('pressure: deck 8 -> 1', botRoundPressure(gMin, 0) === 1);
  check('pressure ladder: down opponent at 4 cards -> 0.55', threatPressure(4) === 0.55 && threatPressure(3) === 0.85 && threatPressure(6) === 0);
  // setPlanLive need math: one King in hand, no jokers -> needs 2 more
  const hand1 = [C(1, 13, 's')];
  const g1 = mkGame(hand1, 1);
  g1.track.discards = [REC(13, 'h'), REC(13, 'd'), REC(13, 'c'), REC(13, 'h'), REC(13, 'd'), REC(13, 'c')]; // 6 more accounted: total 7, 1 left < 2 needed
  check('setPlanLive: 1 King in hand, 7 accounted -> dead', setPlanLive(g1, hand1, 13, accountedNaturals(g1, hand1)) === false);
  const g2 = mkGame(hand1, 1);
  g2.track.discards = [REC(13, 'h'), REC(13, 'd'), REC(13, 'c'), REC(13, 'h'), REC(13, 'd')]; // total 6, 2 left >= 2 needed
  check('setPlanLive: 1 King in hand, 6 accounted -> live', setPlanLive(g2, hand1, 13, accountedNaturals(g2, hand1)) === true);
}

/* ============ (a) dead pair sheds; live pair is kept ============ */
{
  const hand = () => [C(1, 13, 's'), C(2, 13, 'h'), C(3, 4, 'c'), C(4, 7, 'd'), C(5, 9, 'c')];
  const g = mkGame(hand(), 1);
  g.seats[2] = mkSeat(filler(11, 300), true, [setPile(91, 13, [C(50, 13, 's'), C(51, 13, 'h'), C(52, 13, 'd')])]);
  g.track.discards = [REC(13, 'c'), REC(13, 'd'), REC(13, 's')]; // hand 2 + pile 3 + discards 3 = all 8 Kings accounted
  const pick = chooseBotDiscard(g, 0);
  check('(a) dead pair: with all 8 Kings publicly accounted, a King is shed', !!pick && pick.rank === 13, 'picked id=' + (pick && pick.id));
  const gLive = mkGame(hand(), 1);
  const pickLive = chooseBotDiscard(gLive, 0);
  check('(a) control: live Kings are kept, the loose 9 goes', !!pickLive && pickLive.id === 5, 'picked id=' + (pickLive && pickLive.id));
}

/* ============ (b) knock discipline: dead plan, live plan, real completion ============ */
{
  const qd = C(9, 12, 'd');
  function knockGame(discards, botHand, round) {
    const g = mkGame(botHand, round || 2, { window: { card: qd, discarder: 2, nextSeat: 3, knocks: new Map(), resolved: false } });
    g.seats.forEach((s, i) => { s.total = i === 2 ? 0 : 40; }); // seat 2 leads; the free-taker (seat 3) does not
    g.track.discards = discards;
    return g;
  }
  const deadDiscards = [REC(12, 's'), REC(12, 's'), REC(12, 'h'), REC(12, 'h'), REC(12, 'd'), REC(12, 'c')];
  const gDead = knockGame(deadDiscards, [C(1, 12, 'c'), C(2, 3, 'c'), C(3, 8, 's'), C(4, 13, 'h')]);
  check('(b) dead Queens: the pair-making Q♦ is worth 0', cardUsefulness(gDead, 0, qd) === 0, 'u=' + cardUsefulness(gDead, 0, qd));
  check('(b) dead Queens: the penalty knock is refused', assessClaim(gDead, 0, qd, 'knock') === false);
  const gLive = knockGame([], [C(1, 12, 'c'), C(2, 3, 'c'), C(3, 8, 's'), C(4, 13, 'h')]);
  check('(b) live Queens: pair value is back (u = 1.1)', Math.abs(cardUsefulness(gLive, 0, qd) - 1.1) < 1e-9, 'u=' + cardUsefulness(gLive, 0, qd));
  check('(b) live Queens: a bot 40 behind gambles on the speculative 10-point knock (desperation waiver, 2026-12-20)', assessClaim(gLive, 0, qd, 'knock') === true);
  const gTied = knockGame([], [C(1, 12, 'c'), C(2, 3, 'c'), C(3, 8, 's'), C(4, 13, 'h')]);
  gTied.seats.forEach(s => { s.total = 0; }); // tied for the lead: no desperation
  check('(b) live Queens, tied for the lead: Fix 3 still refuses a speculative 10-point penalty knock', assessClaim(gTied, 0, qd, 'knock') === false);
  const gDone = knockGame([], [C(1, 12, 'c'), C(2, 12, 's'), C(3, 13, 'c'), C(4, 13, 's'), C(5, 13, 'h'), C(6, 3, 'd'), C(7, 4, 'd')], 1);
  check('(b) Q♦ completes two sets (u = 3): the knock is taken', assessClaim(gDone, 0, qd, 'knock') === true);
  // denial exception: the free-taker leads AND has tracked interest in Queens
  const gDeny = knockGame([], [C(1, 12, 'c'), C(2, 3, 'c'), C(3, 8, 's'), C(4, 13, 'h')]);
  gDeny.seats.forEach((s, i) => { s.total = i === 3 ? 0 : 40; }); // now the free-taker (seat 3) is the leader
  gDeny.track.knockInterest[3] = [REC(12, 'h')];
  check('(b) denial: leader free-taker with tracked Queen interest -> speculative knock allowed', assessClaim(gDeny, 0, qd, 'knock') === true);
}

/* ============ (e) desperation: behind bots gamble and knock more (Kyle, 2026-12-20) ============ */
{
  const g0 = mkGame([C(1, 5, 'c')], 1);
  check('(e) desperation is 0 for the leader / a tied bot', botDesperation(g0, 0) === 0);
  const g30 = mkGame([C(1, 5, 'c')], 1); g30.seats[0].total = 30;
  check('(e) 30 behind in round 1 -> d = 0.5', Math.abs(botDesperation(g30, 0) - 0.5) < 1e-9, 'd=' + botDesperation(g30, 0));
  const g30L = mkGame([C(1, 5, 'c')], 7); g30L.seats[0].total = 30;
  check('(e) the same 30 behind in round 7 counts far more (d = 0.95)', Math.abs(botDesperation(g30L, 0) - 0.95) < 1e-9, 'd=' + botDesperation(g30L, 0));
  const g200 = mkGame([C(1, 5, 'c')], 3); g200.seats[0].total = 200;
  check('(e) desperation caps at 1', botDesperation(g200, 0) === 1);
  // baseline knock appetite: a live pair-maker gets knocked for even when tied
  const sixD = C(9, 6, 'd');
  const gPair = mkGame([C(1, 6, 'c'), C(2, 3, 'c'), C(3, 8, 's'), C(4, 13, 'h')], 2, { window: { card: sixD, discarder: 2, nextSeat: 3, knocks: new Map(), resolved: false } });
  check('(e) tied bot knocks for a live pair-maker (the old bar refused this)', assessClaim(gPair, 0, sixD, 'knock') === true);
  // discard differential: a tied bot protects its Ace pair; a bot 100 behind sheds one
  const gSafe = mkGame([C(1, 1, 's'), C(2, 1, 'h'), C(3, 3, 'd')], 2);
  const safePick = chooseBotDiscard(gSafe, 0);
  check('(e) tied bot sheds the loose 3♦ and protects the Ace pair', !!safePick && safePick.id === 3, 'picked id=' + (safePick && safePick.id));
  const gDes = mkGame([C(1, 1, 's'), C(2, 1, 'h'), C(3, 3, 'd')], 2);
  gDes.seats[0].total = 100;
  const desPick = chooseBotDiscard(gDes, 0);
  check('(e) a bot 100 behind breaks the pair and sheds an Ace', !!desPick && desPick.id === 1, 'picked id=' + (desPick && desPick.id));
}

/* ============ (f) pile-play intelligence: plays ranked by points shed (Kyle, 2026-12-23) ============ */
{
  const jokerRun = { id: 91, type: 'run', suit: 'h', entries: [
    { card: C(50, 5, 'h'), as: 5, moves: 0 },
    { card: JK(51), as: 6, moves: 1 },
    { card: C(52, 7, 'h'), as: 7, moves: 0 },
    { card: C(53, 8, 'h'), as: 8, moves: 0 },
  ] };
  // a run-replace is a clean shed: the freed joker is re-homed inside
  // the same pile, never in the replacer's hand — so it ranks by the
  // natural's points like any other play
  const gRep = mkGame([C(1, 6, 'h'), C(2, 3, 'c')], 3);
  gRep.seats[0].down = true;
  gRep.seats[1].piles = [jokerRun];
  const repPlays = rankBotPlays(gRep, 0);
  check('(f) the run-replace is offered and valued at the natural\'s points (6)',
    repPlays.some(p => p.kind === 'run-replace') && botPlayValue(gRep, 0, repPlays.find(p => p.kind === 'run-replace')) === 6,
    JSON.stringify(repPlays));
  // a joker already in hand is the most valuable play on the board
  const gJ = mkGame([JK(1), C(2, 3, 'c')], 3);
  gJ.seats[0].down = true;
  gJ.seats[1].piles = [runPile(94, 'd', 9, 4)];
  const jPlays = rankBotPlays(gJ, 0);
  check('(f) a joker in hand ranks as the top play (50 points shed)',
    jPlays.length > 0 && jPlays[0].cardId === 1 && botPlayValue(gJ, 0, jPlays[0]) === 50, JSON.stringify(jPlays));
}

/* ============ (g) Chelsey's catch: suits must not matter in a sets round (2026-12-24) ============ */
{
  // the left player once took a 9♦. In Round 1 (sets only) that must NOT
  // protect the bot's 10♦ over its 10♠; in Round 2 (a run is in the
  // contract) the suit signal is real and it must.
  const hand10 = () => [C(1, 10, 'd'), C(2, 10, 's'), C(3, 5, 'c'), C(4, 5, 'h'), C(5, 5, 's')];
  const gR1 = mkGame(hand10(), 1);
  gR1.track.takes[1] = [REC(9, 'd')];
  const pickR1 = chooseBotDiscard(gR1, 0);
  check('(g) round 1: a 9♦ take does not protect the 10♦ — the two 10s tie and the first goes',
    !!pickR1 && pickR1.id === 1, 'picked id=' + (pickR1 && pickR1.id));
  const gR2 = mkGame(hand10(), 2);
  gR2.track.takes[1] = [REC(9, 'd')];
  const pickR2 = chooseBotDiscard(gR2, 0);
  check('(g) round 2 (run in contract): the 9♦ take does protect the 10♦ — the 10♠ goes',
    !!pickR2 && pickR2.id === 2, 'picked id=' + (pickR2 && pickR2.id));
  // same-turn pair protection: the bot just picked the 10♦ up off the pile
  const gProt = mkGame([C(1, 10, 's'), C(2, 10, 'd'), C(3, 8, 'c'), C(4, 8, 'd')], 1, { drawnFromPile: true, drawnId: 2 });
  const protPick = chooseBotDiscard(gProt, 0);
  check('(g) same-turn: after taking the 10♦ the bot sheds an 8, never the 10♠ it pairs with',
    !!protPick && protPick.id === 3, 'picked id=' + (protPick && protPick.id));
  const gCtl = mkGame([C(1, 10, 's'), C(2, 10, 'd'), C(3, 8, 'c'), C(4, 8, 'd')], 1);
  const ctlPick = chooseBotDiscard(gCtl, 0);
  check('(g) control: with no pickup this turn, a 10 is the shed (the priciest pair)',
    !!ctlPick && ctlPick.id === 1, 'picked id=' + (ctlPick && ctlPick.id));
}

/* ============ (h) LAY DOWN FIRST (Kyle, 2026-12-25) ============ */
{
  // Round 3 (two runs of 4). The bot holds one full run and three cards
  // of the second, plus a heavy hand (86 points) while an opponent sits
  // at 2 cards — maximum exposure math. A joker completes the laydown.
  const handH = () => [C(1, 4, 'h'), C(2, 5, 'h'), C(3, 6, 'h'), C(4, 7, 'h'), C(5, 9, 's'), C(6, 10, 's'), C(7, 11, 's'), C(8, 1, 'c'), C(9, 13, 'd'), C(10, 3, 'c'), C(11, 2, 'd')];
  const gH = mkGame(handH(), 3);
  gH.seats[1].hand = filler(2);
  check('(h) a joker that lays the bot down is TAKEN as the draw, despite 50-point exposure',
    assessClaim(gH, 0, JK(90), 'draw') === true);
  check('(h) the same joker is KNOCKED for, penalty card and all — laying down beats taking points',
    assessClaim(gH, 0, JK(90), 'knock') === true);
  check('(h) a natural card completing the run (Q♠) is taken too',
    assessClaim(gH, 0, C(92, 12, 's'), 'draw') === true);
  check('(h) control: a card that completes nothing (K♣) is still refused under the same exposure',
    assessClaim(gH, 0, C(91, 13, 'c'), 'draw') === false);
}

/* ============ (c) dead run plan sheds the high spade; live control keeps it ============ */
{
  const hand = () => [C(1, 9, 's'), C(2, 10, 's'), C(3, 4, 'h'), C(4, 5, 'h'), C(5, 8, 'c')];
  const g = mkGame(hand(), 3);
  g.track.discards = [REC(8, 's'), REC(8, 's'), REC(11, 's'), REC(11, 's')]; // both 8♠ and both J♠ are gone
  const pick = chooseBotDiscard(g, 0);
  check('(c) dead run plan: the 10♠ is shed ahead of the live hearts', !!pick && pick.id === 2, 'picked id=' + (pick && pick.id));
  const gLive = mkGame(hand(), 3);
  const pickLive = chooseBotDiscard(gLive, 0);
  check('(c) control: with the spade run alive, the loose 8♣ goes instead', !!pickLive && pickLive.id === 5, 'picked id=' + (pickLive && pickLive.id));
}

/* ============ (d) no pair keep in a run-only round ============ */
{
  const g = mkGame([C(1, 13, 's'), C(2, 13, 'h'), C(3, 6, 'd'), C(4, 7, 'd'), C(5, 2, 'c')], 3);
  const pick = chooseBotDiscard(g, 0);
  check('(d) round 3 (runs only): a King from the dead-end pair is discarded, not a run builder', !!pick && pick.rank === 13, 'picked id=' + (pick && pick.id));
}

/* ============ (e) pressure: stale pair kept early, shed late; grouping never shed ============ */
{
  const hand = () => [C(1, 13, 's'), C(2, 13, 'h'), C(3, 4, 'c'), C(4, 9, 'd')];
  const gEarly = mkGame(hand(), 1);
  const pickEarly = chooseBotDiscard(gEarly, 0);
  check('(e) early (full deck, no threat): the live pair is kept, the 9 goes', !!pickEarly && pickEarly.id === 4, 'picked id=' + (pickEarly && pickEarly.id));
  const gLate = mkGame(hand(), 1, { deck: deckOf(6) });
  gLate.seats[2] = mkSeat([C(60, 3, 'c'), C(61, 5, 'd'), C(62, 8, 'h')], true, []);
  check('(e) pressure is maxed late (low deck + down opponent at 3)', botRoundPressure(gLate, 0) === 1, 'p=' + botRoundPressure(gLate, 0));
  const pickLate = chooseBotDiscard(gLate, 0);
  check('(e) late: the stale pair is shed for points', !!pickLate && pickLate.rank === 13, 'picked id=' + (pickLate && pickLate.id));
  const gGroup = mkGame([C(1, 13, 's'), C(2, 13, 'h'), C(3, 13, 'd'), C(4, 12, 's'), C(5, 12, 'h'), C(6, 12, 'd'), C(7, 1, 'c')], 1, { deck: deckOf(6) });
  gGroup.seats[2] = mkSeat([C(60, 3, 'c'), C(61, 5, 'd'), C(62, 8, 'h')], true, []);
  const pickGroup = chooseBotDiscard(gGroup, 0);
  check('(e) max pressure never sheds a full legal grouping — the loose Ace goes', !!pickGroup && pickGroup.id === 7, 'picked id=' + (pickGroup && pickGroup.id));
}

/* ============ (f) down-bot shedding policy ============ */
{
  // f1: Ace (safe, non-playing) + King pair + a playable 5 -> the Ace goes
  const g1 = mkGame([], 2);
  g1.seats[0] = mkSeat([C(1, 1, 'd'), C(2, 13, 's'), C(3, 13, 'h'), C(4, 5, 'c')], true, []);
  g1.seats[2] = mkSeat(filler(11, 300), true, [setPile(91, 5, [C(50, 5, 's'), C(51, 5, 'h'), C(52, 5, 'd')])]);
  const p1 = chooseBotDiscard(g1, 0);
  check('(f1) down bot sheds the safe Ace; the playable 5 and the pair are not chosen first', !!p1 && p1.id === 1, 'picked id=' + (p1 && p1.id));
  // f2: the Ace is a direct gift (left player's tracked interest), a safe King exists -> the King goes
  const g2 = mkGame([], 2);
  g2.seats[0] = mkSeat([C(1, 1, 'd'), C(2, 13, 's'), C(3, 3, 'c')], true, []);
  g2.track.knockInterest[1] = [REC(1, 'h')];
  const p2 = chooseBotDiscard(g2, 0);
  check('(f2) down bot avoids gifting the wanted Ace and sheds the safe King', !!p2 && p2.id === 2, 'picked id=' + (p2 && p2.id));
  // f3a: every card playable; one is a direct gift to the left player's own pile -> shed the other
  const g3 = mkGame([], 2);
  g3.seats[0] = mkSeat([C(1, 5, 'c'), C(2, 9, 'd')], true, []);
  g3.seats[1] = mkSeat(filler(4, 200), true, [setPile(91, 5, [C(50, 5, 's'), C(51, 5, 'h'), C(52, 5, 'd')])]);
  g3.seats[3] = mkSeat(filler(6, 400), true, [runPile(92, 'd', 5, 4)]); // ♦ 5-6-7-8: the 9♦ extends it
  const p3 = chooseBotDiscard(g3, 0);
  check('(f3a) forced playable shed: the non-gift 9♦ goes, not the gift 5♣', !!p3 && p3.id === 2, 'picked id=' + (p3 && p3.id));
  // f3b: every card playable, no gifts -> points ascending (smallest gift away)
  const g4 = mkGame([], 2);
  g4.seats[0] = mkSeat([C(1, 8, 'c'), C(2, 3, 'd')], true, []);
  g4.seats[2] = mkSeat(filler(11, 300), true, [setPile(93, 8, [C(53, 8, 's'), C(54, 8, 'h'), C(55, 8, 'd')]), runPile(94, 'd', 4, 4)]);
  const p4 = chooseBotDiscard(g4, 0);
  check('(f3b) forced playable shed with no gifts: the cheaper 3♦ goes', !!p4 && p4.id === 2, 'picked id=' + (p4 && p4.id));
  // f4: joker + high cards, no desperation conditions -> a high card goes, the joker stays
  const g5 = mkGame([], 2);
  g5.seats[0] = mkSeat([JK(1), C(2, 1, 's'), C(3, 13, 'd'), C(4, 4, 'c')], true, []);
  const p5 = chooseBotDiscard(g5, 0);
  check('(f4) down bot sheds the Ace and keeps the joker (joker rules unchanged)', !!p5 && p5.id === 2, 'picked id=' + (p5 && p5.id));
}

/* ============ (g) randomized soak: legality + joker exceptions only ============ */
{
  let seq = 20000;
  const shoe = [];
  for (let d = 0; d < 2; d++) for (const s of ['s', 'h', 'd', 'c']) for (let r = 1; r <= 13; r++) shoe.push({ rank: r, suit: s, joker: false });
  for (let j = 0; j < 4; j++) shoe.push({ rank: 0, suit: 'j', joker: true });
  const rnd = n => Math.floor(Math.random() * n);
  function drawCards(n) {
    const out = [];
    while (out.length < n) { const c = shoe[rnd(shoe.length)]; out.push({ id: seq++, rank: c.rank, suit: c.suit, joker: c.joker }); }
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
  let violations = 0, turns = 0, downTurns = 0, jokerDiscards = 0;
  for (let iter = 0; iter < 1500; iter++) {
    const round = 1 + rnd(7);
    const g = mkGame(drawCards(3 + rnd(12)), round, { deck: deckOf(rnd(64)) });
    g.seats[0].down = rnd(3) === 0;
    if (g.seats[0].down) g.seats[0].piles = randPiles();
    for (let i = 1; i < 4; i++) {
      g.seats[i].down = rnd(3) === 0;
      g.seats[i].hand = drawCards(rnd(14));
      if (g.seats[i].down) g.seats[i].piles = randPiles();
    }
    // random public history: discards and knock interest
    const nd = rnd(20);
    for (let k = 0; k < nd; k++) { const c = shoe[rnd(shoe.length)]; g.track.discards.push({ rank: c.rank, suit: c.suit, joker: c.joker, by: rnd(4) }); }
    if (rnd(3) === 0) { const c = shoe[rnd(shoe.length)]; (g.track.knockInterest[1] = g.track.knockInterest[1] || []).push({ rank: c.rank, suit: c.suit, joker: c.joker }); }
    if (rnd(4) === 0 && g.seats[0].hand.length) { g.drawnFromPile = true; g.drawnId = g.seats[0].hand[rnd(g.seats[0].hand.length)].id; }
    let pick;
    try { pick = chooseBotDiscard(g, 0); } catch (err) { violations++; console.log('  soak: EXCEPTION at iter ' + iter + ': ' + err.message); continue; }
    turns++;
    if (g.seats[0].down) downTurns++;
    if (!pick || !g.seats[0].hand.some(c => c.id === pick.id)) { violations++; console.log('  soak: pick not in hand at iter ' + iter); continue; }
    if (!botDiscardLegal(g, g.seats[0], pick)) { violations++; console.log('  soak: illegal discard at iter ' + iter); continue; }
    if (pick.joker) {
      jokerDiscards++;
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
  check('(g) soak: ' + turns + ' turns (' + downTurns + ' down-bot), every discard legal, in hand, no crashes', violations === 0, 'violations=' + violations);
  check('(g) soak: the down-bot policy was genuinely exercised (> 200 down turns)', downTurns > 200, 'downTurns=' + downTurns);
  console.log('  soak: joker discards observed: ' + jokerDiscards + ' / ' + turns + ' (all inside the exceptions)');
}

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
