#!/usr/bin/env node
/* Sort buttons build (v18-sortfix):
   CHANGE 1 — the hand sort buttons key the Ace HIGH (14, after the
   King) in BOTH Sort: Rank and Sort: Suit. Display only: these units
   drive the REAL client code extracted from public/index.html
   (bbSortRankKey + sortHand + the SUITSEQ helpers) and pin the exact
   orderings, incl. jokers last and the 2 still lowest.
   CHANGE 2 (CORRECTED) — the sort buttons are available at ALL times
   while the game screen is up. An earlier build gated them to the
   arrange phase and the viewer's own turn (renderActions only
   appended them inside those branches), so they vanished the moment
   your turn ended and you could only sort by dragging. That gate is
   GONE: the buttons are static markup in a permanent #sortbar above
   the hand, wired once to sortHand, and the server accepts the sort
   act at any time (it is handled before the turn gate in the
   dispatcher — "rearranging your own hand is allowed at any time"),
   exactly like drag-rearranging. The DOM/geometry side lives in
   scripts/geometry-sortgate.js; here we pin the source shape and
   that the server sort path is untouched by the gate's removal.
   Run: node scripts/test-sortgate.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* ---- extract the REAL sort code: SUITSEQ block + SORTKEY block +
        sortHand itself, driven with stubbed view/send/renderGame ---- */
const regionStart = html.indexOf('/* SUITSEQ-BEGIN');
const regionEnd = html.indexOf("$('readyBtn')", regionStart);
if (regionStart < 0 || regionEnd < 0 || regionEnd <= regionStart) {
  console.error('FAIL: sort code region not found in index.html'); process.exit(1);
}
const sent = [];
const view = { game: { myHand: [] } };
const { sortHand, bbSortRankKey } = new Function('view', 'send', 'renderGame',
  html.slice(regionStart, regionEnd) + '\nreturn { sortHand, bbSortRankKey };')(
  view, o => sent.push(o), () => {});

const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
const JK = id => ({ id, rank: 0, suit: 'j', joker: true });
function runSort(hand, by) {
  sent.length = 0;
  view.game.myHand = hand.slice();
  sortHand(by);
  return {
    ids: view.game.myHand.map(c => c.id),
    sentOrder: sent.length === 1 && sent[0].t === 'act' && sent[0].a === 'sort' ? sent[0].order : null,
  };
}

/* ---- rank key units ---- */
check('bbSortRankKey: Ace keys 14 (after the King)', bbSortRankKey(C(1, 1, 's')) === 14);
check('bbSortRankKey: King keys 13, Queen 12, 2 keys 2 (unchanged)',
  bbSortRankKey(C(2, 13, 's')) === 13 && bbSortRankKey(C(3, 12, 's')) === 12 && bbSortRankKey(C(4, 2, 's')) === 2);

/* ---- Sort: Rank — Aces after Kings, 2 lowest, jokers last ---- */
const rankHand = [C(1, 13, 's'), C(2, 1, 'h'), C(3, 2, 'c'), C(4, 12, 'd'), C(5, 11, 's'), JK(6), C(7, 1, 's'), C(8, 3, 'h'), C(9, 1, 'd')];
const r = runSort(rankHand, 'rank');
check('rank sort: 2,3,J,Q,K then Aces (suit tiebreak S,H,D) then joker',
  JSON.stringify(r.ids) === JSON.stringify([3, 8, 5, 4, 1, 7, 2, 9, 6]), r.ids.join(','));
check('rank sort: every Ace sits after the King',
  r.ids.indexOf(1) < r.ids.indexOf(7) && r.ids.indexOf(1) < r.ids.indexOf(2) && r.ids.indexOf(1) < r.ids.indexOf(9));
check('rank sort sends the same order to the server as the sort act',
  JSON.stringify(r.sentOrder) === JSON.stringify(r.ids), JSON.stringify(r.sentOrder));

/* ---- Sort: Suit — Ace after King WITHIN its suit, jokers last ---- */
const suitHand = [C(1, 13, 'h'), C(2, 1, 'h'), C(3, 12, 'h'), C(4, 1, 's'), C(5, 13, 's'), JK(6), C(7, 2, 'h')];
const s = runSort(suitHand, 'suit');
check('suit sort: Hearts 2,Q,K,A then Spades K,A then joker (Ace HIGH in-suit)',
  JSON.stringify(s.ids) === JSON.stringify([7, 3, 1, 2, 5, 4, 6]), s.ids.join(','));
check('suit sort: Ace of Hearts after King of Hearts, Ace of Spades after King of Spades',
  s.ids.indexOf(1) < s.ids.indexOf(2) && s.ids.indexOf(5) < s.ids.indexOf(4));
check('suit sort: joker still last, 2 still lowest in its suit',
  s.ids[s.ids.length - 1] === 6 && s.ids[0] === 7);

/* ---- Change 2 (corrected): NO gate anywhere — static #sortbar ---- */
check('the backwards gate is gone: no canSort / addSortBtns / myturn anywhere in the client',
  !html.includes('canSort') && !html.includes('addSortBtns') && !html.includes('myturn'));
check('renderActions no longer appends the sort buttons in any branch',
  !html.includes("btn('Sort:") && !html.includes('btn("Sort:'));
check('the sort buttons are static markup in #sortbar with their long-standing labels',
  html.includes('<div id="sortbar"><button class="btn small" id="btnSortRank" type="button">Sort: Rank</button>' +
    '<button class="btn small" id="btnSortSuit" type="button">Sort: Suit</button></div>'));
check('#sortbar sits inside the game screen, directly above the hand',
  html.indexOf('id="scr-game"') < html.indexOf('id="sortbar"') &&
  html.indexOf('id="sortbar"') < html.indexOf('id="handwrap"'));
check('#sortbar is a fixed-height flex child (flex:none) so it can never squeeze the hand',
  /#sortbar\{[^}]*flex:none/.test(html));
check('the static buttons are wired once to sortHand',
  html.includes("$('btnSortRank').onclick = () => sortHand('rank');") &&
  html.includes("$('btnSortSuit').onclick = () => sortHand('suit');"));

/* ---- the server side of the mechanism: the sort act is handled
        BEFORE the turn gate, i.e. sorting is legal at any time (this
        is why drag-rearranging always worked and the buttons can too) ---- */
const sortActAt = serverSrc.indexOf("m.t === 'act' && m.a === 'sort'");
const turnGateAt = serverSrc.indexOf("game.turn !== myIdx || game.phase !== 'turn'", sortActAt);
check('server handles the sort act before the turn gate (sort is legal at any time)',
  sortActAt > 0 && turnGateAt > sortActAt,
  'sortAct@' + sortActAt + ' turnGate@' + turnGateAt);
check('server sort handler still validates the order against the seat hand',
  serverSrc.slice(sortActAt, sortActAt + 400).includes('sorted.length === seat.hand.length'));

/* ---- client-only change: the server sort/game logic is untouched ---- */
check('server.js contains no display sort key (bbSortRankKey is client-only)',
  !serverSrc.includes('bbSortRankKey'));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
