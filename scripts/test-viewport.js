#!/usr/bin/env node
/* Automated checks for two client fixes:
   1) FULL-SCREEN VIEWPORT — on the user's iPhone Pro Max (440x956pt) the
      app container ended ~63pt short of the physical screen bottom (flat
      band underneath, hand clipped mid-card): the iOS standalone layout
      viewport was shorter than the screen and .screen (absolute inset:0
      inside height:100%) followed it. The app now sizes itself from the
      REAL measured viewport: bbSyncAppHeight keeps a --app-height custom
      property at window.innerHeight px (load / resize / orientation /
      every screen change) and .screen is fixed with height:var(--app-height).
      html also wears the wood background so any residual gap is invisible.
   2) CHAT BUTTON — the floating chat fab sat on top of the LAY DOWN
      button. The toggle now lives IN the midrow, directly left of the
      deck, as a normal layout element; the lobby keeps a fixed copy.
   Geometric proof lives in scripts/geometry-viewport.js (Playwright);
   this suite pins the mechanism. The iOS viewport quirk itself cannot
   be reproduced in Chromium — on-device confirmation rests with the user.
   Run: node scripts/test-viewport.js  (exit 1 on any failure) */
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
function rule(selectorRe) {
  const m = html.match(selectorRe);
  return m ? m[0] : '';
}

/* ============ 1) viewport mechanism ============ */
check(':root provides the 100dvh fallback for --app-height',
  rule(/:root\{[^}]*\}/).includes('--app-height:100dvh'));
const screenRule = rule(/\.screen\{[^}]*\}/);
check('.screen is fixed and sized from --app-height',
  screenRule.includes('position:fixed') && screenRule.includes('height:var(--app-height, 100dvh)'), screenRule.slice(0, 140));
check('.screen no longer relies on inset:0/height:100%',
  !screenRule.includes('inset:0'));
check('.screen keeps the frost-band top padding (62px + safe-area)',
  screenRule.includes('padding:calc(62px + env(safe-area-inset-top, 0px))'));
check('html wears the wood table background (no flat foreign band)',
  /html\{[^}]*linear-gradient\(160deg/.test(html));

{
  const b = html.indexOf('/* APPHEIGHT-BEGIN'), e = html.indexOf('/* APPHEIGHT-END */');
  if (b < 0 || e < 0) { console.error('FAIL: APPHEIGHT markers not found'); process.exit(1); }
  const block = html.slice(b, e);
  check('sync reads window.innerHeight into --app-height',
    block.includes('window.innerHeight') && block.includes("setProperty('--app-height'"));
  check('sync is registered on resize and orientationchange',
    block.includes("addEventListener('resize'") && block.includes("addEventListener('orientationchange'"));
  // drive the real function against a fake viewport
  const listeners = {};
  const props = {};
  const fakeDoc = { documentElement: { style: { setProperty(k, v) { props[k] = v; } } } };
  const fakeWin = { innerHeight: 956, addEventListener(ev, fn) { listeners[ev] = fn; } };
  const { bbSyncAppHeight } = new Function('window', 'document', 'setTimeout',
    block + '\nreturn { bbSyncAppHeight };')(fakeWin, fakeDoc, () => {});
  check('on load the var is the measured innerHeight', props['--app-height'] === '956px', props['--app-height']);
  check('resize listener is the sync function', listeners.resize === bbSyncAppHeight && listeners.orientationchange === bbSyncAppHeight);
  fakeWin.innerHeight = 893;
  listeners.resize();
  check('a resize re-syncs to the new innerHeight', props['--app-height'] === '893px', props['--app-height']);
  fakeWin.innerHeight = 0;
  listeners.orientationchange();
  check('a zero innerHeight never clobbers the var', props['--app-height'] === '893px');
}
{
  const showBody = html.slice(html.indexOf('function show(id)'), html.indexOf('function err('));
  check('show() re-syncs the height on every screen change', showBody.includes('bbSyncAppHeight()'));
}

/* ============ 2) chat button placement ============ */
{
  const iMid = html.indexOf('id="midrow"'), iFab = html.indexOf('id="chatfab"'), iDeck = html.indexOf('id="deckslot"');
  check('the chat toggle sits inside the midrow, before the deck',
    iMid >= 0 && iFab > iMid && iDeck > iFab, 'midrow@' + iMid + ' chat@' + iFab + ' deck@' + iDeck);
  check('exactly one in-midrow chat toggle', (html.match(/id="chatfab"/g) || []).length === 1);
  check('chat column carries the hidden label spacer (aligns with the deck card)',
    html.includes('visibility:hidden">CHAT<'));
  const fabRule = rule(/#chatfab\{[^}]*\}/);
  check('midrow chat toggle is a ~48px circle in normal flow (not fixed, not hidden)',
    fabRule.includes('width:48px') && fabRule.includes('height:48px') && fabRule.includes('border-radius:50%')
    && !fabRule.includes('position:fixed') && !fabRule.includes('display:none'), fabRule);
  const lobbyRule = rule(/#chatfabLobby\{[^}]*\}/);
  check('the lobby keeps its own fixed chat toggle, hidden until shown',
    lobbyRule.includes('position:fixed') && lobbyRule.includes('display:none') && lobbyRule.includes('width:48px'), lobbyRule.slice(0, 120));
  check('lobby toggle shows via .on', rule(/#chatfabLobby\.on\{[^}]*\}/).includes('display:block'));
  const showBody = html.slice(html.indexOf('function show(id)'), html.indexOf('function err('));
  check('show() raises the lobby toggle only in the lobby',
    showBody.includes("$('chatfabLobby').classList.toggle('on', id === 'scr-lobby')"));
  check('both toggles open the same chat panel',
    html.includes("$('chatfab').onclick = () => $('chatpanel').classList.toggle('on');")
    && html.includes("$('chatfabLobby').onclick = () => $('chatpanel').classList.toggle('on');"));
  check('the old floating game fab rule is gone', !/#chatfab\{[^}]*bottom:calc\(118px/.test(html));
}

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
