#!/usr/bin/env node
/* Automated checks for the resilience fixes:
   1. SCORES is a toggle (tap on -> splash stays, tap again -> it hides),
      not press-and-hold.
   2. Server {t:'error'} messages surface on an in-game toast while the
      game screen is up (menu/records error boxes are invisible there).
   3. No zombie tables: a dropped socket shows a "Connection lost" banner,
      and after a reconnect the server's authed.inRoom flag decides — if
      the account is seated nowhere while the client still shows a game,
      the table comes down and the "Game interrupted" notice shows.
   Extracts the REAL marked blocks from public/index.html and drives them
   against DOM stubs, plus source assertions on client and server.
   Run: node scripts/test-resilience.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
function block(beginMark, endMark, label) {
  const b = html.indexOf(beginMark), e = html.indexOf(endMark);
  if (b < 0 || e < 0 || e <= b) { console.error('FAIL: ' + label + ' markers not found'); process.exit(1); }
  return html.slice(b, e + endMark.length);
}
function makeEl() {
  const classes = new Set();
  return {
    textContent: '',
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
      toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : !!force; if (on) classes.add(c); else classes.delete(c); return on; },
    },
  };
}
function makeDollar(ids) {
  const els = {};
  ids.forEach(id => { els[id] = makeEl(); });
  return { els, $: id => els[id] };
}

/* ================= 1. Scores toggle ================= */
const scoresSrc = block('/* SCORES-BEGIN', '/* SCORES-END */', 'SCORES');
{
  const { els, $ } = makeDollar(['ovlScores', 'topbar', 'btnHoldScores']);
  let renders = 0;
  const api = new Function('$', 'renderScoresTable',
    scoresSrc + '\nreturn { bbSetScores, bbToggleScores, isOn: () => scoresOn };')($, () => { renders++; });

  check('scores start hidden', api.isOn() === false && !els.ovlScores.classList.contains('on'));
  const on = api.bbToggleScores();
  check('first tap pins the scores splash up', on === true && els.ovlScores.classList.contains('on'));
  check('showing scores renders the table once', renders === 1, 'renders=' + renders);
  check('topbar rides above the overlay while scores are up', els.topbar.classList.contains('above'));
  check('button shows its on state', els.btnHoldScores.classList.contains('gold') && els.btnHoldScores.textContent === 'HIDE SCORES');
  const off = api.bbToggleScores();
  check('second tap hides the scores splash', off === false && !els.ovlScores.classList.contains('on'));
  check('hiding restores the button and topbar', !els.topbar.classList.contains('above') && !els.btnHoldScores.classList.contains('gold') && els.btnHoldScores.textContent === 'SCORES');
  api.bbSetScores(true); api.bbSetScores(true);
  check('bbSetScores(true) is idempotent', api.isOn() === true && els.ovlScores.classList.contains('on'));
}
check('no press-and-hold wiring remains on the scores button',
  !html.includes('scoresHold') && !html.includes("$('btnHoldScores').addEventListener"));
check('scores button is a click toggle', html.includes("$('btnHoldScores').onclick = () => bbToggleScores();"));
check('scores backdrop click also dismisses', html.includes("e.target === $('ovlScores') && scoresOn"));
check('button no longer says HOLD', !html.includes('HOLD FOR SCORES') && html.includes('id="btnHoldScores">SCORES</button>'));

/* ================= 2. In-game error toast ================= */
const errSrc = block('/* ERRTOAST-BEGIN', '/* ERRTOAST-END */', 'ERRTOAST');
{
  const { els, $ } = makeDollar(['gametoast']);
  const errCalls = [];
  const api = new Function('$', 'err', errSrc + '\nreturn { bbRouteError, bbShowGameToast };')($, (id, msg) => errCalls.push([id, msg]));

  api.bbRouteError('That draw is not available.', true);
  check('in-game error still reaches menu + records boxes',
    errCalls.some(c => c[0] === 'menuError' && c[1] === 'That draw is not available.') &&
    errCalls.some(c => c[0] === 'recError' && c[1] === 'That draw is not available.'));
  check('in-game error ALSO lands on the toast', els.gametoast.textContent === 'That draw is not available.' && els.gametoast.classList.contains('on'));
}
{
  const { els, $ } = makeDollar(['gametoast']);
  const api = new Function('$', 'err', errSrc + '\nreturn { bbRouteError };')($, () => {});
  api.bbRouteError('Menu-side problem.', false);
  check('off-game error does NOT touch the toast', els.gametoast.textContent === '' && !els.gametoast.classList.contains('on'));
}
check('error handler routes through bbRouteError with game-screen visibility',
  html.includes("bbRouteError(m.msg, $('scr-game').classList.contains('on'))"));
check('gametoast element lives inside the game screen',
  html.indexOf('id="gametoast"') > html.indexOf('id="scr-game"') &&
  html.indexOf('id="gametoast"') < html.indexOf('id="connbanner"'));
check('gametoast style exists', /#gametoast\{/.test(html) && /#gametoast\.on\{/.test(html));

/* ================= 3. Zombie table ================= */
const zombieSrc = block('/* ZOMBIE-BEGIN', '/* ZOMBIE-END */', 'ZOMBIE');
const { bbGameIsGone } = new Function(zombieSrc + '\nreturn { bbGameIsGone };')();
const staleGameView = { inGame: true, phase: 'game' };
check('reconnect + server says not seated + stale game view => game is gone',
  bbGameIsGone({ t: 'authed', inRoom: false }, staleGameView) === true);
check('reconnect + server says not seated + stale lobby view => game is gone',
  bbGameIsGone({ t: 'authed', inRoom: false }, { inGame: false, phase: 'lobby' }) === true);
check('reconnect + server still seats us => NOT gone (rejoin path preserved)',
  bbGameIsGone({ t: 'authed', inRoom: true }, staleGameView) === false);
check('fresh load (no local view) + not seated => NOT gone, no false alarm',
  bbGameIsGone({ t: 'authed', inRoom: false }, null) === false);
check('authed without the inRoom field => NOT gone (no guessing)',
  bbGameIsGone({ t: 'authed' }, staleGameView) === false);
check('non-authed messages never trigger the exit',
  bbGameIsGone({ t: 'state', inRoom: false }, staleGameView) === false);

/* Drive the REAL gameGoneNotice: the stale view must be dropped, the
   interrupted notice shown, and the table chrome (banner, knock button,
   end-of-round/game overlays, scores) all cleared. */
{
  const goneB = html.indexOf('function gameGoneNotice()');
  const goneE = html.indexOf("$('btnGoneMenu').onclick", goneB);
  if (goneB < 0 || goneE < 0) { console.error('FAIL: gameGoneNotice source not found'); process.exit(1); }
  const { els, $ } = makeDollar(['connbanner', 'ovlRoundEnd', 'ovlGameEnd', 'knockBtn', 'ovlGone', 'ovlPause']);
  els.connbanner.classList.add('on'); els.knockBtn.classList.add('on'); els.ovlPause.classList.add('on');
  const shown = [];
  const selected = new Set([42]);
  const scoresCalls = [];
  const api = new Function('$', 'show', 'selected', 'bbSetScores',
    'let view = { inGame: true, phase: "game" }; let prevPhase = "turn";\n' +
    html.slice(goneB, goneE) +
    '\nreturn { gameGoneNotice, getView: () => view };')(
    $, id => shown.push(id), selected, on => scoresCalls.push(on));
  api.gameGoneNotice();
  check('gameGoneNotice drops the stale view', api.getView() === null);
  check('gameGoneNotice returns to the menu screen', shown.includes('scr-menu'));
  check('gameGoneNotice shows the interrupted notice', els.ovlGone.classList.contains('on'));
  check('gameGoneNotice clears banner, knock button and end overlays',
    !els.connbanner.classList.contains('on') && !els.knockBtn.classList.contains('on') &&
    !els.ovlRoundEnd.classList.contains('on') && !els.ovlGameEnd.classList.contains('on') &&
    !els.ovlPause.classList.contains('on'));
  check('gameGoneNotice resets scores and clears the selection',
    scoresCalls.length === 1 && scoresCalls[0] === false && selected.size === 0);
}
check('interrupted notice overlay exists with a Back to Menu button',
  html.includes('id="ovlGone"') && html.includes('id="btnGoneMenu"') && html.includes('BACK TO MENU'));
check('handle() runs the zombie check on authed', html.includes('if (bbGameIsGone(m, view)) gameGoneNotice();'));
check('connection-lost banner element + style exist', html.includes('id="connbanner"') && /#connbanner\.on\{/.test(html));
check('socket close during a game raises the banner',
  html.includes("if (view && view.inGame) $('connbanner').classList.add('on');"));
check('socket open lowers the banner', html.includes("ws.onopen = () => {\n    $('connbanner').classList.remove('on');"));

/* Server side: the inRoom signal itself. */
check('server authedMsg carries inRoom from acctRoom',
  serverSrc.includes('function authedMsg(') && serverSrc.includes('inRoom: acctRoom.has(acct.username)'));
check('server has exactly one literal authed payload (inside authedMsg)',
  serverSrc.split("t: 'authed'").length - 1 === 1,
  'count=' + (serverSrc.split("t: 'authed'").length - 1));
check('all authed sends go through authedMsg (7 call sites: create/auth/setName/transfer + save/resume/abandon refreshes)',
  serverSrc.split('send(ws, authedMsg(').length - 1 === 7,
  'count=' + (serverSrc.split('send(ws, authedMsg(').length - 1));
check('rejoin still sends the restored state view after authed',
  serverSrc.includes("send(ws, { t: 'state', view: viewFor(room, idx) });"));

/* ================= versions + syntax ================= */
check('client marker bumped', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));
{
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  let parseOk = blocks.length > 0;
  blocks.forEach((src, i) => { try { new vm.Script(src); } catch (e) { parseOk = false; console.log('  script block ' + i + ' parse error: ' + e.message); } });
  check('all ' + blocks.length + ' inline script blocks parse', parseOk);
  let serverOk = true, swOk = true;
  try { new vm.Script(serverSrc); } catch (e) { serverOk = false; console.log('  server.js parse error: ' + e.message); }
  try { new vm.Script(sw); } catch (e) { swOk = false; console.log('  sw.js parse error: ' + e.message); }
  check('server.js parses', serverOk);
  check('sw.js parses', swOk);
}

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
