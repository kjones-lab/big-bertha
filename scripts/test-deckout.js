#!/usr/bin/env node
/* Automated checks for the DECK-OUT rule change (user, 2026-12-11,
   corrected semantics): the deck is NEVER reshuffled. When the deck
   runs out:
   - a turn draw that takes the last card lets the turn proceed
     NORMALLY (act stage: lay down / pile plays / discard), and the
     round ends the moment that discard lands — no knock window opens
     on the final discard;
   - a knock penalty card that takes the last card lets the knock
     resolve fully (winner keeps discard + penalty), then the round
     ends BEFORE the next player's turn begins;
   - every hand is scored exactly as it stands (numbers face, J/Q/K 10,
     Ace 20, Joker 50); nobody scores 0 unless they went out;
   - the ending flows through the normal round-end machinery with
     endReason 'deck' (client splash: "Deck ran out — round over."),
     and in Round 7 it ends the game.
   Exercises the REAL server functions extracted from server.js, plus
   the REAL renderRoundEnd extracted from public/index.html.
   Run: node scripts/test-deckout.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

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

/* ============ Load the REAL server functions with stubs ============ */
const mainBlock = sliceBetween(serverSrc, 'function doFlip', 'function botTakeTurn', 'main block');
const prelude = `
  function broadcastRoom() {}
  const __timers = [];
  function later(g, ms, fn) { __timers.push(fn); }
  function fireTimers() { const q = __timers.splice(0); q.forEach(f => f()); }
  const FLIP_BEAT_MS = 1200, BOT_FLIP_MIN_MS = 2800, BOT_FLIP_MAX_MS = 4500, BOT_MINE_MIN_MS = 2200, BOT_MINE_MAX_MS = 3500, BOT_KNOCK_MIN_MS = 1800, BOT_KNOCK_MAX_MS = 4200;
  const R = (a, b) => a;
  function shuffle(a) { return a; }
  function seatBotControlled() { return false; }
  function clearIdleTimer() {}
  function armIdleTimer() {}
  function clearAwayTimers() {}
  function saveStore() {}
  function boardPiles() { return []; }
  function cardPoints(c) { if (c.joker) return 50; if (c.rank === 1) return 20; if (c.rank >= 11) return 10; return c.rank; }
  function handPoints(h) { return h.reduce((t, c) => t + cardPoints(c), 0); }
  function clearGameTimers(g) { g.timers = []; }
  function botTakeTurn() {}
  function maybeFlip() {}
  const store = { accounts: {} };
  const CONTRACT_LABEL = ['2 sets of 3', 'a set of 3 + a run of 4', '2 runs of 4', '3 sets of 3', '2 sets of 3 + a run of 4', 'a set of 3 + 2 runs of 4', '3 runs of 4'];
`;
const api = new Function('crypto', prelude + mainBlock + `
  return { resolveWindow, registerKnock, doDiscard, applyDraw, advanceRound, __timers, fireTimers };
`)(require('crypto'));
const { resolveWindow, registerKnock, doDiscard, applyDraw, __timers, fireTimers } = api;

/* ============ Fixtures ============ */
const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
function makeSeat(hand) {
  return { hand, down: false, piles: [], ready: true, total: 0, roundScores: [], jokersUsed: 0, name: 'T', isBot: false, connected: true, quit: false };
}
function makeGame(hands) {
  const seats = [0, 1, 2, 3].map(i => makeSeat(hands[i] || []));
  return {
    room: null, mode: 'single', round: 1, dealer: 3, phase: 'turn',
    seats, deck: [], discardPile: [], lastDiscard: null, lastDiscardTaker: null, lastDiscardKind: null, flipId: null, flipCard: null, liveDiscardId: null,
    turn: 0, stage: 'act', playsLeft: 0, laidThisTurn: false,
    drawnId: null, drawnFromPile: false, mustDeck: false, flipAvailable: null,
    window: null, outSeat: -1, endReason: null, timers: [], track: { takes: {}, knockInterest: {}, discards: [] },
    snapshots: [], ended: false,
  };
}
const rs = (g, i) => g.seats[i].roundScores[g.round - 1];

/* ============ (1) turn draw takes the last card: turn finishes, discard ends the round ============ */
{
  const g = makeGame([
    [C(101, 5, 'h'), C(102, 9, 'c')],                    // 14 pts
    [C(111, 7, 'd'), C(112, 13, 's'), C(113, 2, 'h')],    // drawer
    [C(131, 0, null, true)],                             // joker: 50 pts
    [C(141, 11, 'h')],                                   // 10 pts
  ]);
  g.deck = [C(120, 1, 'c')]; // the last card in the deck: an ace (20)
  g.turn = 1; g.stage = 'draw';
  check('(1) the last-card draw succeeds', applyDraw(g, 1, 'deck') === true);
  check('(1) the drawn card is in the drawer\u2019s hand and the deck is empty',
    g.seats[1].hand.some(c => c.id === 120) && g.deck.length === 0);
  check('(1) the turn does NOT end on the draw — the act stage proceeds normally',
    g.phase === 'turn' && g.stage === 'act' && g.turn === 1);
  // the drawer sheds the K♠ (10 pts): 7 + 10 + 2 + 20 − 10 = 29 left
  check('(1) the finishing discard is accepted', doDiscard(g, 1, 112) === true);
  check('(1) the round ends the moment the discard lands',
    g.phase === 'roundEnd' && g.endReason === 'deck' && g.outSeat === -1);
  check('(1) the final discard sits on the pile (it landed)', g.discardPile[g.discardPile.length - 1].id === 112 && g.lastDiscard.id === 112);
  check('(1) NO knock window opens on the final discard', g.window === null);
  check('(1) a would-be knocker gets nothing', registerKnock(g, 2) === false && g.window === null);
  check('(1) every hand scored as it stands — the shed card is NOT counted for the discarder',
    rs(g, 0) === 14 && rs(g, 1) === 29 && rs(g, 2) === 50 && rs(g, 3) === 10,
    'scores: ' + [0, 1, 2, 3].map(i => rs(g, i)).join('/'));
  check('(1) nobody scored 0 and totals match', [0, 1, 2, 3].every(i => rs(g, i) > 0 && g.seats[i].total === rs(g, i)));
}

/* ============ (2) knock penalty takes the last card: knock resolves, round ends before the next turn ============ */
{
  const X = C(201, 6, 'd'); // the discard being knocked for (6 pts)
  const g = makeGame([
    [C(250, 5, 's'), C(251, 5, 'd')],   // discarder: 10 pts
    [C(230, 8, 'c')],                   // next player: 8 pts
    [C(220, 4, 's')],                   // knocker: 4 pts before the win
    [C(240, 1, 'd')],                   // 20 pts
  ]);
  g.deck = [C(210, 12, 'h')]; // exactly one card left: the penalty (Q = 10 pts)
  g.discardPile = [C(200, 3, 'c'), X];
  g.lastDiscard = X; g.lastDiscardKind = 'discard'; g.liveDiscardId = 201;
  g.turn = 0; g.phase = 'window';
  g.window = { card: X, discarder: 0, nextSeat: 1, knocks: new Map([[2, Date.now()]]), resolved: false, endsAt: Date.now() + 5000 };
  resolveWindow(g);
  check('(2) the winner keeps BOTH the discard and the penalty card',
    g.seats[2].hand.some(c => c.id === 201) && g.seats[2].hand.some(c => c.id === 210) && g.deck.length === 0);
  check('(2) the round ends before the next player\u2019s turn begins',
    g.phase === 'roundEnd' && g.turn === 0 && g.endReason === 'deck' && g.outSeat === -1 && g.window === null);
  check('(2) the winner\u2019s score counts both taken cards (4 + 6 + 10 = 20)',
    rs(g, 2) === 20 && rs(g, 0) === 10 && rs(g, 1) === 8 && rs(g, 3) === 20,
    'scores: ' + [0, 1, 2, 3].map(i => rs(g, i)).join('/'));
}

/* ============ (3) Round 7 deck-out ends the GAME through the normal machinery ============ */
{
  const g = makeGame([
    [C(301, 1, 's'), C(302, 13, 'h'), C(303, 12, 'c')],  // 40 pts
    [C(311, 10, 'h')],                                  // drawer: sheds the drawn 9 -> 10 pts
    [C(331, 1, 'h'), C(332, 5, 'c')],                    // 25 pts
    [C(341, 8, 's'), C(342, 7, 's')],                    // 15 pts
  ]);
  g.round = 7;
  g.seats.forEach(s => { s.roundScores = [5, 5, 5, 5, 5, 5]; s.total = 30; });
  g.deck = [C(320, 9, 'd')];
  g.turn = 1; g.stage = 'draw';
  check('(3) round-7 last-card draw + discard lands in roundEnd',
    applyDraw(g, 1, 'deck') === true && doDiscard(g, 1, 320) === true && g.phase === 'roundEnd' && g.endReason === 'deck');
  check('(3) totals include the deck-out round', g.seats.map(s => s.total).join(',') === '70,40,55,45',
    'totals: ' + g.seats.map(s => s.total).join(','));
}
{
  // same shape, but drive the REAL endRound -> later(advanceRound) -> endGame chain
  const g = makeGame([
    [C(301, 1, 's'), C(302, 13, 'h'), C(303, 12, 'c')],
    [C(311, 10, 'h')],
    [C(331, 1, 'h'), C(332, 5, 'c')],
    [C(341, 8, 's'), C(342, 7, 's')],
  ]);
  g.round = 7;
  g.seats.forEach(s => { s.roundScores = [5, 5, 5, 5, 5, 5]; s.total = 30; });
  g.deck = [C(320, 9, 'd')];
  g.turn = 1; g.stage = 'draw';
  applyDraw(g, 1, 'deck');
  __timers.length = 0;
  doDiscard(g, 1, 320);
  check('(3) endRound scheduled exactly the advance step', __timers.length === 1);
  fireTimers();
  check('(3) the game ends: phase gameEnd with final places by total (lowest wins)',
    g.phase === 'gameEnd' && g.ended === true && (g.places || []).join(',') === '4,1,3,2',
    'places: ' + (g.places || []).join(','));
  check('(3) final totals stand', g.seats.map(s => s.total).join(',') === '70,40,55,45');
}

/* ============ (4) the reshuffle path is GONE ============ */
{
  check('(4) checkDeck no longer exists in the server', !serverSrc.includes('checkDeck'));
  check('(4) no code path rebuilds the deck from the discard pile',
    !serverSrc.includes('game.deck = shuffle(game.discardPile)') && !/reshuffle/i.test(serverSrc));
  check('(4) the view exposes the ending reason', serverSrc.includes('endReason: game.endReason || null'));
}

/* ============ (5) a normal out-ending is unchanged ============ */
{
  const g = makeGame([
    [C(401, 5, 'h')],
    [C(410, 9, 's')],   // goes out by discarding their last card
    [C(420, 3, 'd')],
    [C(430, 2, 'c')],
  ]);
  g.deck = [C(402, 3, 'h'), C(403, 4, 'h')];
  g.turn = 1; g.stage = 'act';
  check('(5) discarding the last card still goes out', doDiscard(g, 1, 410) === true && g.phase === 'roundEnd');
  check('(5) the out player scores 0 and the reason is \u2018out\u2019',
    g.outSeat === 1 && g.endReason === 'out' && rs(g, 1) === 0 && rs(g, 0) === 5 && rs(g, 2) === 3 && rs(g, 3) === 2);
}
{
  const g = makeGame([[], [C(520, 7, 'c'), C(521, 2, 'd')], [], []]);
  g.deck = [C(502, 3, 'h'), C(503, 4, 'h'), C(504, 6, 's')];
  g.turn = 1; g.stage = 'act';
  check('(5) an ordinary discard with cards in the deck still opens the knock window',
    doDiscard(g, 1, 520) === true && g.phase === 'window' && g.window && g.window.card.id === 520);
}

/* ============ (6) client: splash line + rules text ============ */
{
  const scoresSrc = sliceBetween(html, 'function scoresRows', 'function renderScoresTable', 'scoresRows');
  const roundEndSrc = sliceBetween(html, 'function renderRoundEnd', "$('btnNextRound')", 'renderRoundEnd');
  const els = {};
  const $ = id => els[id] || (els[id] = { textContent: '', innerHTML: '' });
  const esc = s => String(s);
  const cardEl = () => ({ outerHTML: '<i class="mini"></i>' });
  const { renderRoundEnd } = new Function('$', 'esc', 'cardEl', scoresSrc + '\n' + roundEndSrc + '\nreturn { renderRoundEnd };')($, esc, cardEl);
  const seats = ['Ann', 'Bob', 'Cid', 'Dee'].map((name, i) => ({ name, roundScores: [0, 0, 10 + i], total: 30 + i, hand: [] }));
  renderRoundEnd({ round: 3, outSeat: -1, endReason: 'deck', seats });
  check('(6) deck-out splash title has no \u2018went out\u2019', els.roundEndTitle.textContent === 'Round 3 over', els.roundEndTitle.textContent);
  check('(6) deck-out splash shows the reason line', els.roundEndBody.innerHTML.includes('Deck ran out — round over.'));
  renderRoundEnd({ round: 3, outSeat: 1, endReason: 'out', seats });
  check('(6) normal splash still names the player who went out', els.roundEndTitle.textContent === 'Round 3 over — Bob went out!', els.roundEndTitle.textContent);
  check('(6) normal splash does NOT show the deck line', !els.roundEndBody.innerHTML.includes('Deck ran out'));
  check('(6) rules page states the new rule', html.includes('If the deck runs out, there is no reshuffle.'));
  check('(6) rules page no longer promises a reshuffle', !html.includes('reshuffled into a new deck'));
}

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL DECK-OUT CHECKS PASSED');
process.exit(failures ? 1 : 0);
