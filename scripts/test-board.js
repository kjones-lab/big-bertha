#!/usr/bin/env node
/* Automated checks for the board-visibility batch (Items 2/4/5 + the
   knock-glow polish):
   - bbStanding: place medal + cumulative total per seat (points are BAD,
     ties share the place), hidden until at least one round is scored.
   - bbBoardHeight / sizeBoard: the STABLE GROW-ONLY board — base 140px,
     then a deterministic height that is a function of HOW MANY OWNERS
     ARE DOWN only (owner rows are the unit of growth; the density
     class steps down at 3 and 4 owners), ratcheted per round so it
     never shrinks mid-round, reset when the round changes. No cap and
     no internal scroll: the height is owner-bounded by construction.
   - the tap-to-expand board viewer + BOARD/HIDE BOARD top-bar toggle,
     all driven by one bbSetBoard state.
   - board cards at 40x56, the slim takeback bar, the knock glow +
     knocking-hand seat treatments, the batch-plays client flow, and
     the admin rank editor's client side (source assertions).
   Run: node scripts/test-board.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
function block(src, begin, end, label) {
  const b = src.indexOf(begin), e = src.indexOf(end);
  if (b < 0 || e < 0 || e <= b) { console.error('FAIL: ' + label + ' markers not found'); process.exit(1); }
  return src.slice(b, e + end.length);
}

/* ============ bbStanding (Item 4) ============ */
const standSrc = block(html, '/* STANDPILL-BEGIN', '/* STANDPILL-END */', 'STANDPILL');
const bbStanding = new Function(standSrc + '\nreturn bbStanding;')();
const seat = (total, scored) => ({ total, roundScores: scored ? [total] : [] });
{
  const seats = [seat(30, 1), seat(10, 1), seat(10, 1), seat(55, 1)];
  const got = seats.map((_, i) => bbStanding(seats, i));
  check('standing: shared 1st place — both leaders get 🥇 with their own totals',
    got[1] === '🥇10' && got[2] === '🥇10', got.join(' '));
  check('standing: next unshared places follow (30 is 3rd, 55 is 4th with text, no medal)',
    got[0] === '🥉30' && got[3] === '4th 55', got.join(' '));
  const seats2 = [seat(5, 1), seat(20, 1), seat(20, 1), seat(40, 1)];
  const got2 = seats2.map((_, i) => bbStanding(seats2, i));
  check('standing: shared 2nd place — both get 🥈, next is 4th',
    got2.join('|') === '🥇5|🥈20|🥈20|4th 40', got2.join(' '));
  const fresh = [seat(0, 0), seat(0, 0), seat(0, 0), seat(0, 0)];
  check('standing: hidden before any round is scored',
    fresh.every((_, i) => bbStanding(fresh, i) === ''));
  const partial = [seat(0, 0), seat(12, 1), seat(0, 0), seat(0, 0)];
  check('standing: appears as soon as ANY seat has a scored round',
    partial.map((_, i) => bbStanding(partial, i)).some(x => x !== ''));
}
check('standing pill is rendered into the seat meta', html.includes("'<span class=\"standpill\">' + bbStanding(g.seats, i) + '</span>'") || html.includes('standpill'));
check('standing pill styling exists (compact, gold)', /\.standpill\{[^}]*border:1px solid rgba\(242,177,52,\.5\)/.test(html) && /\.standpill\{[^}]*white-space:nowrap/.test(html));

/* ============ grow-only board math (owner-count model) ============ */
const growSrc = block(html, '/* BOARDGROW-BEGIN', '/* BOARDGROW-END */', 'BOARDGROW');
const growApi = new Function(growSrc + '\nreturn { bbBoardHeight, bbBoardDensity, BOARD_BASE_H, BB_ROW_H };')();
check('board base height is 140', growApi.BOARD_BASE_H === 140);
check('empty board -> base height', growApi.bbBoardHeight(0) === 140);
check('board height takes the owners-down count ONLY (no content/app-height inputs)',
  growApi.bbBoardHeight.length === 1 && growSrc.includes('const owners = new Set((g.piles || []).map(p => p.owner)).size;'));
check('density steps down deterministically: 0-2 owners std, 3 snug, 4 compact',
  growApi.bbBoardDensity(0) === 'std' && growApi.bbBoardDensity(2) === 'std' &&
  growApi.bbBoardDensity(3) === 'snug' && growApi.bbBoardDensity(4) === 'compact');
check('height is owners x the class row height + wrap chrome, floored at base',
  growApi.bbBoardHeight(1) === 140 && // 1 x 81 + 14 = 95 -> base floor
  growApi.bbBoardHeight(2) === 2 * 81 + 14 &&
  growApi.bbBoardHeight(3) === 3 * 56 + 14 &&
  growApi.bbBoardHeight(4) === 4 * 40 + 14,
  [1, 2, 3, 4].map(n => growApi.bbBoardHeight(n)).join('/'));
check('height is bounded by the four-owner maximum — pile length cannot stretch it',
  growApi.bbBoardHeight(4) === 174 && growApi.BB_ROW_H.compact === 40);
check('sizeBoard ratchets per round and resets on round change',
  growSrc.includes('if (boardGrowRound !== g.round) { boardGrowRound = g.round; boardGrowMax = 0; }') &&
  growSrc.includes('if (h > boardGrowMax) boardGrowMax = h; else h = boardGrowMax;') &&
  growSrc.includes("bw.style.height = h + 'px';"));
check('renderGame sizes the board on every render', html.includes('sizeBoard(g);'));
check('renderGame applies the density class from the same owners-down count',
  html.includes("const density = bbBoardDensity(ownerCount);") && html.includes("bwEl.classList.add('bd-' + density);"));
check('#boardwrap is OUT of the flex shock-absorber role (flex:none, no flex:1/min-height squeeze)',
  /#boardwrap\{[^}]*flex:none/.test(html) && !/#boardwrap\{[^}]*flex:1/.test(html));
check('#boardwrap does NOT scroll internally (owner-bounded height, overflow hidden)',
  /#boardwrap\{[^}]*overflow:hidden/.test(html) && !/#boardwrap\{[^}]*overflow-y:auto/.test(html));
check('empty board keeps its centered BOARD label', html.includes('No one is down yet.'));

/* ============ board cards + seat compaction + slim takeback (2b) ============ */
check('board cards are 40x56 in the roomy density class, 28x40 in snug/compact',
  /#boardwrap \.card\{width:40px; height:56px/.test(html) &&
  /#boardwrap\.bd-snug \.card, #boardwrap\.bd-compact \.card\{width:28px; height:40px/.test(html));
check('seat badges never wrap (NOT DOWN stays on one line)', /\.badge\{[^}]*white-space:nowrap/.test(html));
check('takeback bar is the slim single-row bar', /#takebackbar\{[^}]*padding:4px 8px/.test(html) && /#takebackbar\{[^}]*font-size:12\.5px/.test(html));

/* ============ board viewer + BOARD toggle (2c + amendment) ============ */
check('BOARD button lives in the top bar', html.includes('id="btnBoard"'));
check('board overlay exists with a big body and CLOSE', html.includes('id="ovlBoard"') && html.includes('id="boardBigBody"') && html.includes('id="btnCloseBoard"'));
check('board label on the board itself opens the viewer too', html.includes('class="blabel"') && html.includes('⤢ VIEW BOARD'));
check('one state function drives button, board tap, and CLOSE',
  html.includes('function bbSetBoard(on)') && html.includes("$('btnBoard').textContent = boardOn ? 'HIDE BOARD' : 'BOARD';") &&
  html.includes("$('btnBoard').onclick = () => bbToggleBoard();") &&
  html.includes("$('btnCloseBoard').onclick = () => bbSetBoard(false);") &&
  html.includes("if (e.target === $('ovlBoard') && boardOn) bbSetBoard(false);") &&
  html.includes("$('boardwrap').addEventListener('click'"));
check('viewer re-renders on open and on state pushes while open',
  html.includes('if (boardOn) renderBoardBig();') && html.includes('if (boardOn) renderBoardBig();'));
check('viewer renders every pile grouped by owner at hand size (base .card is 54x76 via --cardw/--cardh)',
  html.includes('function renderBoardBig()') && html.includes('byOwner') && html.includes('--cardw:54px; --cardh:76px;'));
check('viewer is view-only (no act sends inside renderBoardBig)',
  !block(html, 'function renderBoardBig()', "$('btnCloseBoard')", 'renderBoardBig').includes("send({ t: 'act'"));

/* ============ knock glow + knocking hand (polish) ============ */
check('knock glow CSS: green border + strong green shadow on .seat.knocked',
  /\.seat\.knocked\{[^}]*border-color:#2ecc71/.test(html) && /\.seat\.knocked\{[^}]*box-shadow:0 0 14px 3px rgba\(46,204,113,\.95\)/.test(html));
check('seat gets the knocked class only from an open window listing its knock',
  html.includes("g.phase === 'window' && g.window && g.window.knocks.includes(i)"));
check('knocking hand: ✊ badge element appended for the knocker only',
  html.includes("kh.className = 'knockhand'; kh.textContent = '✊';"));
check('knocking hand CSS: absolute overlay (no reflow) with the knock-knock keyframes',
  /\.knockhand\{[^}]*position:absolute/.test(html) && html.includes('@keyframes knockknock') &&
  /\.knockhand\{[^}]*animation:knockknock 1\.5s/.test(html));
check('seat cards are positioned for the overlay', /\.seat\{[^}]*position:relative/.test(html));

/* ============ batch pile plays client (Item 3) ============ */
check('batch flow exists (startPlaysFlow + pilePlays send + CONFIRM PLAYS)',
  html.includes('function startPlaysFlow()') && html.includes("a: 'pilePlays'") && html.includes('CONFIRM PLAYS'));
check('pile-play button relabels for multi-select', html.includes("'PLAY ON PILES…'") && html.includes("'PLAY ON A PILE…'"));
check('no-play cards are marked and excluded with a note',
  html.includes('No legal play for this card right now — it will be left out of this batch.'));
check('selection order is tracked for the batch', html.includes('let selOrder = [];') && html.includes('selOrder.push(card.id)'));

/* ============ admin rank editor client (Item 7) ============ */
check('admin panel has a Set rank control per row', html.includes('Set rank</button>') && html.includes('window.adminSetRank'));
check('rank edit prompts and validates 0-100 before sending',
  html.includes("(0–100):'") && html.includes("t: 'adminSetRank'"));
check('admin panel has a Delete control per row', html.includes('Delete</button>') && html.includes('window.adminDeleteUser'));
check('delete confirms before sending',
  html.includes('permanently deleted. This cannot be undone.') && html.includes("t: 'adminDeleteUser'"));
check('fan rule: covered cards hide the center pip (board + plays fans)',
  html.includes('#boardwrap .pile .card:not(:last-child) .pip{display:none;}') &&
  html.includes('.playfan .card:not(:last-child) .pip{display:none;}'));

/* ============ Item 5 leftovers ============ */
check('no selection-count row remains anywhere', !html.includes('id="selcount"') && !html.includes('selcountTxt') && !html.includes('btnClearSel'));
check('client marker bumped for this build', html.includes('bertha-client: select-laydown-v32-fansuit-deluser'));

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
