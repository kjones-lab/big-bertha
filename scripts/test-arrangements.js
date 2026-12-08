#!/usr/bin/env node
/* Automated check for the select-then-arrange laydown flow.
   Extracts the REAL arrangement functions from public/index.html and the
   REAL validation functions from server.js and exercises them.
   Run: node scripts/test-arrangements.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const begin = html.indexOf('/* ARRANGEMENTS-BEGIN');
const end = html.indexOf('/* ARRANGEMENTS-END */');
if (begin < 0 || end < 0) { console.error('FAIL: ARRANGEMENTS markers not found in index.html'); process.exit(1); }
const clientSrc = html.slice(begin, end);
const { bbArrangements } = new Function(clientSrc + '\nreturn { bbArrangements };')();

const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const s0 = serverSrc.indexOf('function setAssignment');
const s1 = serverSrc.indexOf('/* Pile plays');
if (s0 < 0 || s1 < 0) { console.error('FAIL: server validation slice not found'); process.exit(1); }
const { validateGrouping } = new Function(serverSrc.slice(s0, s1) + '\nreturn { validateGrouping };')();

let idSeq = 0;
const C = (rank, suit) => ({ id: ++idSeq, rank, suit });
const J = () => ({ id: ++idSeq, joker: true });
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* 1. Six 10s in Round 1 (two decks: duplicate faces included) -> exactly ONE
      arrangement: two sets of 3. */
idSeq = 0;
const sixTens = [C(10, 's'), C(10, 'h'), C(10, 'd'), C(10, 'c'), C(10, 's'), C(10, 'h')];
const a1 = bbArrangements(sixTens, ['set', 'set']);
check('six 10s -> exactly 1 arrangement', a1.length === 1, 'got ' + a1.length);
check('six 10s -> two sets of 3', a1.length === 1 && a1[0].groups.length === 2 && a1[0].groups.every(g => g.type === 'set' && g.cardIds.length === 3));

/* 2. Four 2s + two jokers in Round 1 -> exactly TWO distinct arrangements:
      {2,2,2}+{2,J,J} and {2,2,J}+{2,2,J} (by faces/joker counts). */
idSeq = 100;
const deuces = [C(2, 's'), C(2, 'h'), C(2, 'd'), C(2, 'c'), J(), J()];
const a2 = bbArrangements(deuces, ['set', 'set']);
check('four 2s + 2 jokers -> exactly 2 arrangements (deduped)', a2.length === 2, 'got ' + a2.length);
const jokerCounts = a2.map(opt => opt.groups.map(g => g.assign.filter(a => { const c = deuces.find(x => x.id === a.id); return c.joker; }).length).sort().join('+')).sort();
check('arrangements differ by joker split (0+2 and 1+1)', jokerCounts.join(' / ') === '0+2 / 1+1', jokerCounts.join(' / '));

/* 3. Joker window choice: 5s 7s + 2 jokers as one run (plus a fixed second
      run) in Round 3 -> exactly 2 arrangements, jokers = {4,6} or {6,8},
      i.e. the popup can show what each joker represents in each option. */
idSeq = 200;
const runHand = [C(5, 's'), C(7, 's'), J(), J(), C(9, 'h'), C(10, 'h'), C(11, 'h'), C(12, 'h')];
const a3 = bbArrangements(runHand, ['run', 'run']);
check('joker run -> exactly 2 arrangements (two windows)', a3.length === 2, 'got ' + a3.length);
const jokerAsSets = a3.map(opt => {
  const g = opt.groups.find(gr => gr.cardIds.includes(runHand[2].id));
  return g.assign.filter(a => { const c = runHand.find(x => x.id === a.id); return c.joker; }).map(a => a.as).sort((x, y) => x - y).join(',');
}).sort();
check('joker identities shown per arrangement ({4,6} and {6,8})', jokerAsSets.join(' / ') === '4,6 / 6,8', jokerAsSets.join(' / '));

/* 4. Invalid selections are rejected (0 arrangements -> "don't make" pop-up). */
idSeq = 300;
const pairs = [C(5, 's'), C(5, 'h'), C(9, 'd'), C(9, 'c'), C(3, 's'), C(3, 'h')];
check('three pairs -> 0 arrangements', bbArrangements(pairs, ['set', 'set']).length === 0);
idSeq = 400;
const fiveCards = [C(10, 's'), C(10, 'h'), C(10, 'd'), C(10, 'c'), C(10, 's')];
check('wrong card count (5 for Round 1) -> 0 arrangements', bbArrangements(fiveCards, ['set', 'set']).length === 0);
idSeq = 500;
const allJokers = [J(), J(), J(), C(4, 's'), C(4, 'h'), C(4, 'd')];
check('all-joker group is never offered', bbArrangements(allJokers, ['set', 'set']).every(opt => opt.groups.every(g => g.cardIds.some(id => { const c = allJokers.find(x => x.id === id); return !c.joker; }))));

/* 5. Server still validates the classic path (no assign -> server assigns). */
idSeq = 600;
const sTens = [C(10, 's'), C(10, 'h'), C(10, 'd'), C(10, 'c'), C(10, 's'), C(10, 'h'), C(2, 'c')];
const v1 = validateGrouping(sTens, [{ t: 'set' }, { t: 'set' }], [
  { type: 'set', cardIds: [sTens[0].id, sTens[1].id, sTens[2].id] },
  { type: 'set', cardIds: [sTens[3].id, sTens[4].id, sTens[5].id] },
]);
check('server: six 10s as two sets validates (no assign)', !!v1);
const vBad = validateGrouping(sTens, [{ t: 'set' }, { t: 'set' }], [
  { type: 'set', cardIds: sTens.slice(0, 6).map(c => c.id) },
]);
check('server: a 6-card "set" is rejected', vBad === null);

/* 6. Server honors the player's CHOSEN joker assignment: 5s 7s J J laid as
      the 5-6-7-8 window (jokers = 6 and 8), not the default 4-5-6-7. */
idSeq = 700;
const runCards = [C(5, 's'), C(7, 's'), J(), J()];
const chosen = [
  { id: runCards[0].id, as: 5 }, { id: runCards[2].id, as: 6 },
  { id: runCards[1].id, as: 7 }, { id: runCards[3].id, as: 8 },
];
const v2 = validateGrouping(runCards, [{ t: 'run' }], [{ type: 'run', cardIds: runCards.map(c => c.id), assign: chosen }]);
const jokerAs = v2 ? v2[0].assign.filter(a => { const c = runCards.find(x => x.id === a.id); return c.joker; }).map(a => a.as).sort((x, y) => x - y) : [];
check('server: chosen joker window (5-8) is honored', !!v2 && jokerAs.join(',') === '6,8', 'jokers=' + jokerAs.join(','));
const vDefault = validateGrouping(runCards, [{ t: 'run' }], [{ type: 'run', cardIds: runCards.map(c => c.id) }]);
const jokerAsDef = vDefault ? vDefault[0].assign.filter(a => { const c = runCards.find(x => x.id === a.id); return c.joker; }).map(a => a.as).sort((x, y) => x - y) : [];
check('server: default (no assign) still picks lowest window (jokers 4,6)', !!vDefault && jokerAsDef.join(',') === '4,6', 'jokers=' + jokerAsDef.join(','));

/* 7. Server rejects illegal chosen assignments. */
const badWindow = [
  { id: runCards[0].id, as: 5 }, { id: runCards[2].id, as: 6 },
  { id: runCards[1].id, as: 7 }, { id: runCards[3].id, as: 9 },
];
check('server: non-contiguous chosen assignment rejected', validateGrouping(runCards, [{ t: 'run' }], [{ type: 'run', cardIds: runCards.map(c => c.id), assign: badWindow }]) === null);
const badNatural = [
  { id: runCards[0].id, as: 6 }, { id: runCards[2].id, as: 5 },
  { id: runCards[1].id, as: 7 }, { id: runCards[3].id, as: 8 },
];
check('server: natural card on a wrong slot rejected', validateGrouping(runCards, [{ t: 'run' }], [{ type: 'run', cardIds: runCards.map(c => c.id), assign: badNatural }]) === null);

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
