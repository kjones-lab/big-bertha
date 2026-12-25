/* Bot learning (2026-12-25): the collective stats + gentle auto-tune.
   Extracts the REAL learning block from server.js with stubs for
   findGroupings / currentContract / seatBotControlled, then checks:
   classification, the three recorders (human vs bot, eligibility),
   the nudge math (direction, per-game step cap, hard bounds, minimum
   samples, window reset), the big-gap flag for Kyle, and the summary. */
'use strict';
const fs = require('fs');
const serverSrc = fs.readFileSync(__dirname + '/../server.js', 'utf8');

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log('PASS — ' + name + (detail ? '  [' + detail + ']' : ''));
  else { failures++; console.log('FAIL — ' + name + (detail ? '  [' + detail + ']' : '')); }
}
function sliceBetween(src, startSig, endSig, label) {
  const a = src.indexOf(startSig);
  if (a < 0) { console.error('FAIL: ' + label + ' start not found'); process.exit(1); }
  const b = src.indexOf(endSig, a + startSig.length);
  if (b < 0) { console.error('FAIL: ' + label + ' end not found'); process.exit(1); }
  return src.slice(a, b);
}

const block = sliceBetween(serverSrc, 'function newLearnCounters', 'function cardUsefulness', 'learning block');
const prelude = `
  function findGroupings(hand) { return hand.filter(c => !c.joker && c.rank === 5).length >= 3 ? [{}] : []; }
  function currentContract() { return []; }
  function seatBotControlled(s) { return !!s.ctl; }
`;
const api = new Function(prelude + block + `
  return { classifyFor, recordKnockWindow, recordDrawDecision, recordDiscardChoice, updateLearning, learnSummary, learnRate,
           getLEARN: () => LEARN, reset: () => { LEARN = defaultLearn(); } };
`)();
const { classifyFor, recordKnockWindow, recordDrawDecision, recordDiscardChoice, updateLearning, learnSummary } = api;

const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
const JK = (id) => ({ id, rank: 0, suit: null, joker: true });
const seat = (hand, opts) => Object.assign({ hand, down: false, ctl: false }, opts || {});
const mkGame = (seats) => ({ mode: 'single', round: 1, mustDeck: false, seats });

/* ---- classifyFor ---- */
{
  check('classify: a joker is a joker', classifyFor([C(1, 3, 'c')], [], JK(9)) === 'joker');
  check('classify: rank match is a pair-maker', classifyFor([C(1, 9, 'c'), C(2, 2, 'd')], [], C(3, 9, 'h')) === 'pair');
  check('classify: same suit within 2 is proximity', classifyFor([C(1, 7, 'd'), C(2, 2, 'c')], [], C(3, 9, 'd')) === 'prox');
  check('classify: unrelated is none', classifyFor([C(1, 7, 'd'), C(2, 2, 'c')], [], C(3, 13, 's')) === 'none');
  check('classify: third 5 completes (stub groupings)', classifyFor([C(1, 5, 'c'), C(2, 5, 'd')], [], C(3, 5, 's')) === 'completes');
}

/* ---- recordKnockWindow ---- */
{
  api.reset();
  const g = mkGame([
    seat([C(1, 2, 'c')]),                                   // discarder
    seat([C(2, 9, 'c')]),                                   // next seat: MINE!, never a knock opp
    seat([C(3, 9, 'c'), C(4, 2, 'd')], { ctl: true }),      // bot, holds a 9, knocked
    seat([C(5, 9, 'd'), C(6, 4, 'c')]),                     // human, holds a 9, passed
  ]);
  recordKnockWindow(g, { discarder: 0, nextSeat: 1, card: C(9, 9, 'h'), knocks: new Set([2]) });
  const L = api.getLEARN();
  check('knock window: the bot knock counts (opp 1, yes 1)', L.totals.bot.knockPairOpp === 1 && L.totals.bot.knockPairYes === 1, JSON.stringify(L.totals.bot));
  check('knock window: the human pass counts (opp 1, yes 0)', L.totals.human.knockPairOpp === 1 && L.totals.human.knockPairYes === 0, JSON.stringify(L.totals.human));
  check('knock window: the next seat is never counted', L.totals.human.knockPairOpp + L.totals.bot.knockPairOpp === 2);
  g.seats[3].down = true;
  recordKnockWindow(g, { discarder: 0, nextSeat: 1, card: C(10, 9, 's'), knocks: new Set() });
  check('knock window: a down seat is skipped', api.getLEARN().totals.human.knockPairOpp === 1);
  const gT = mkGame([seat([]), seat([]), seat([C(1, 9, 'c')]), seat([C(2, 9, 'd')])]);
  gT.mode = 'tutorial';
  recordKnockWindow(gT, { discarder: 0, nextSeat: 1, card: C(3, 9, 'h'), knocks: new Set([2, 3]) });
  check('knock window: tutorial games teach nothing', api.getLEARN().totals.bot.knockPairOpp === 2);
}

/* ---- recordDrawDecision ---- */
{
  api.reset();
  const g = mkGame([seat([C(1, 9, 'c'), C(2, 2, 'd')]), seat([]), seat([]), seat([])]);
  recordDrawDecision(g, 0, 'deck', C(3, 9, 'h'), g.seats[0].hand);
  recordDrawDecision(g, 0, 'discard', C(4, 9, 's'), g.seats[0].hand);
  const L = api.getLEARN();
  check('draw: pass and take both count (opp 2, yes 1)', L.totals.human.drawPairOpp === 2 && L.totals.human.drawPairYes === 1, JSON.stringify(L.totals.human));
  g.mustDeck = true;
  recordDrawDecision(g, 0, 'deck', C(5, 9, 'd'), g.seats[0].hand);
  check('draw: a forced (mustDeck) draw is not a decision', api.getLEARN().totals.human.drawPairOpp === 2);
  recordDrawDecision(g, 0, 'deck', C(6, 13, 's'), g.seats[0].hand); // not a pair-maker offer
  check('draw: non-pair offers do not feed the knob', api.getLEARN().totals.human.drawPairOpp === 2);
}

/* ---- recordDiscardChoice ---- */
{
  api.reset();
  const g = mkGame([seat([C(1, 8, 'c'), C(2, 8, 'd'), C(3, 3, 's')]), seat([]), seat([]), seat([])]);
  recordDiscardChoice(g, 0, g.seats[0].hand, C(1, 8, 'c')); // breaks the pair of 8s
  recordDiscardChoice(g, 0, g.seats[0].hand, C(3, 3, 's')); // sheds the lone 3
  const L = api.getLEARN();
  check('discard: pair-break and pair-keeper both count (opp 2, yes 1)', L.totals.human.pairOpp === 2 && L.totals.human.pairYes === 1, JSON.stringify(L.totals.human));
  const g2 = mkGame([seat([C(1, 4, 'c'), C(2, 7, 'd'), C(3, 3, 's')]), seat([]), seat([]), seat([])]);
  recordDiscardChoice(g2, 0, g2.seats[0].hand, C(1, 4, 'c'));
  check('discard: holding no pair is no decision', api.getLEARN().totals.human.pairOpp === 2);
}

/* ---- the nudge: direction, step cap, flag, window reset ---- */
{
  api.reset();
  const L = api.getLEARN();
  L.win.human.knockPairOpp = 100; L.win.human.knockPairYes = 80; // humans knock 80%
  L.win.bot.knockPairOpp = 100; L.win.bot.knockPairYes = 30;     // bots knock 30%
  updateLearning();
  check('nudge: bots knock too little -> threshold drops by the capped step (0.02)', Math.abs(L.knockAdj - -0.02) < 1e-9, 'knockAdj=' + L.knockAdj);
  check('nudge: a 50-point gap is FLAGGED for Kyle, not chased', typeof L.flags.knockAdj === 'string' && L.flags.knockAdj.includes('80%'), L.flags.knockAdj || 'no flag');
  check('nudge: the judged window resets', L.win.human.knockPairOpp === 0 && L.win.bot.knockPairOpp === 0);
  check('nudge: games counter moves', L.games === 1);
  check('nudge: untouched knobs stay at zero without samples', L.drawAdj === 0 && L.pairKeepAdj === 0);
}
/* small gap: proportionally smaller step, no flag */
{
  api.reset();
  const L = api.getLEARN();
  L.win.human.knockPairOpp = 100; L.win.human.knockPairYes = 55;
  L.win.bot.knockPairOpp = 100; L.win.bot.knockPairYes = 45;
  updateLearning();
  check('nudge: a 10-point gap moves only 0.01', Math.abs(L.knockAdj - -0.01) < 1e-9, 'knockAdj=' + L.knockAdj);
  check('nudge: a small gap raises no flag', !L.flags.knockAdj);
}
/* bounds: never drift past the cap, however big the gap */
{
  api.reset();
  const L = api.getLEARN();
  L.knockAdj = -0.25;
  L.win.human.knockPairOpp = 200; L.win.human.knockPairYes = 200;
  L.win.bot.knockPairOpp = 200; L.win.bot.knockPairYes = 0;
  updateLearning();
  check('nudge: total drift is hard-bounded (-0.25)', L.knockAdj === -0.25, 'knockAdj=' + L.knockAdj);
}
/* minimum samples: not enough fresh data, no movement, window kept */
{
  api.reset();
  const L = api.getLEARN();
  L.win.human.knockPairOpp = 59; L.win.human.knockPairYes = 59;
  L.win.bot.knockPairOpp = 500; L.win.bot.knockPairYes = 0;
  updateLearning();
  check('nudge: below the sample floor the knob does not move', L.knockAdj === 0);
  check('nudge: below the floor the window is kept for later', L.win.human.knockPairOpp === 59);
}
/* humans knock LESS than bots: the knob moves the other way */
{
  api.reset();
  const L = api.getLEARN();
  L.win.human.pairOpp = 100; L.win.human.pairYes = 10; // humans rarely break pairs
  L.win.bot.pairOpp = 100; L.win.bot.pairYes = 40;     // bots break them more
  updateLearning();
  check('nudge: bots break pairs more than humans -> pair protection rises', Math.abs(L.pairKeepAdj - 0.03) < 1e-9, 'pairKeepAdj=' + L.pairKeepAdj);
}
/* summary shape */
{
  api.reset();
  const L = api.getLEARN();
  L.totals.human.knockPairOpp = 4; L.totals.human.knockPairYes = 3;
  const s = learnSummary();
  check('summary: human knock rate reads 75', s.human.knockPair === 75, JSON.stringify(s.human));
  check('summary: no data reads null, not zero', s.bot.knockPair === null);
  check('summary: flags is an array', Array.isArray(s.flags));
}

console.log(failures ? failures + ' FAILURE(S)' : 'ALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
