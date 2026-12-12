#!/usr/bin/env node
/* Automated checks for the SIMPLIFIED STATUS NOTES (Item 4): the flip /
   knock-window sentences are short now, and the note renders exactly
   once. Exercises the REAL statusMsg + cardText extracted from
   public/index.html:
   - flip:            "Flip card: A♠ — KNOCK to go first."
   - window, viewer is not the next player: "Tammy Two-Shoes discarded the A♠."
   - window, viewer IS the next player:     "Tammy Two-Shoes discarded the A♦." (same plain form — the " — MINE! takes it free." suffix was dropped at the user's request)
   - the old long forms are gone from the client;
   - exactly ONE element carries the note: the client has a single
     #status element and a single writer for it (the reported duplicate
     rendering has no second DOM path; the DOM-level uniqueness is
     asserted live in scripts/geometry-knock.js).
   Also covers the TURN-PHASE simplification: every turn stage variant
   (pre-draw, post-draw, down/act, must-deck, opponent, substituted
   opponent) collapses to the whose-turn sentence only — "Your turn." /
   "{Name}'s turn." — and the old instructional forms are gone.
   Run: node scripts/test-status.js  (exit 1 on any failure) */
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

/* ---- extract the real cardText + statusMsg ---- */
function sliceBetween(src, b, e) {
  const i = src.indexOf(b), j = src.indexOf(e, i);
  if (i < 0 || j < 0) throw new Error('markers not found: ' + b + ' / ' + e);
  return src.slice(i, j);
}
const cardTextSrc = sliceBetween(html, 'function cardText', '/* DEADCARD-BEGIN');
const statusSrc = sliceBetween(html, 'function statusMsg', '</script>');
const fns = new Function('view',
  'const SUIT_GLYPH = { s: "\\u2660", h: "\\u2665", d: "\\u2666", c: "\\u2663" };\n' +
  'const RANK_LABEL = { 1: "A", 11: "J", 12: "Q", 13: "K" };\n' +
  'function rankLabel(r) { return RANK_LABEL[r] || String(r); }\n' +
  cardTextSrc + '\n' + statusSrc + '\nreturn { cardText, statusMsg };');
check('the glyph constants in this harness match the shipped ones',
  html.includes("const SUIT_GLYPH = { s: '♠', h: '♥', d: '♦', c: '♣' };"));

const NAMES = ['Kyle', 'Tammy Two-Shoes', 'Han Slav', 'Betsy Bear'];
function seat(i) { return { name: NAMES[i] }; }
function game(over) {
  return Object.assign({
    phase: 'turn', seats: [0, 1, 2, 3].map(seat), round: 1, contract: '2 sets of 3',
    flipCard: null, window: null, turn: 0, stage: 'draw', deckCount: 40, dealer: 3,
    playsLeft: 0, laidThisTurn: false, mustDeck: false, flipAvailable: null,
  }, over || {});
}

/* ---- (a) flip ---- */
{
  const g = game({ phase: 'flip', flipCard: { rank: 1, suit: 's', joker: false } });
  const view = { you: 0, game: g };
  const { statusMsg } = fns(view);
  check('(a) flip note', statusMsg(g, {}) === 'Flip card: A♠ — KNOCK to go first.', statusMsg(g, {}));
}

/* ---- (b) window, viewer is NOT the next player ---- */
{
  const g = game({ phase: 'window', window: { discarder: 1, nextSeat: 2, knocks: [], card: { rank: 1, suit: 's', joker: false } } });
  const view = { you: 0, game: g };
  const { statusMsg } = fns(view);
  check('(b) window note for a non-next player', statusMsg(g, {}) === 'Tammy Two-Shoes discarded the A♠.', statusMsg(g, {}));
}

/* ---- (c) window, viewer IS the next player ---- */
{
  const g = game({ phase: 'window', window: { discarder: 1, nextSeat: 2, knocks: [], card: { rank: 1, suit: 'd', joker: false } } });
  const view = { you: 2, game: g };
  const { statusMsg } = fns(view);
  check('(c) window note for the next player is the plain discard form (no MINE! suffix)',
    statusMsg(g, {}) === 'Tammy Two-Shoes discarded the A♦.', statusMsg(g, {}));
}

/* ---- the dropped suffix appears in NO window state, for any viewer role ---- */
{
  let leaked = '';
  for (const you of [0, 1, 2, 3]) {
    const g = game({ phase: 'window', window: { discarder: 1, nextSeat: 2, knocks: [], card: { rank: 1, suit: 'd', joker: false } } });
    const { statusMsg } = fns({ you, game: g });
    const out = statusMsg(g, {});
    if (out.includes('MINE! takes it free')) leaked = 'viewer ' + you + ': ' + out;
  }
  check('(c2) "MINE! takes it free" appears in no window state', leaked === '', leaked);
}

/* ---- the discarder's own text is untouched ---- */
{
  const g = game({ phase: 'window', window: { discarder: 1, nextSeat: 2, knocks: [], card: { rank: 1, suit: 's', joker: false } } });
  const view = { you: 1, game: g };
  const { statusMsg } = fns(view);
  check('discarder still sees the table-deciding note', statusMsg(g, {}) === 'You discarded the A♠. The table is deciding…', statusMsg(g, {}));
}

/* ---- (d) turn phase: whose turn, nothing more ---- */
{
  const cases = [
    // [label, game overrides, viewer, me, expected]
    ['viewer pre-draw', {}, 0, {}, 'Your turn.'],
    ['viewer post-draw, not down', { stage: 'act' }, 0, { down: false }, 'Your turn.'],
    ['viewer down/act stage', { stage: 'act', playsLeft: 3 }, 0, { down: true }, 'Your turn.'],
    ['viewer must-deck draw', { mustDeck: true }, 0, {}, 'Your turn.'],
    ["opponent's turn (pre-draw)", { turn: 3 }, 0, {}, "Betsy Bear's turn."],
    ["opponent's turn (act stage)", { turn: 2, stage: 'act' }, 0, {}, "Han Slav's turn."],
  ];
  for (const [label, over, you, me, want] of cases) {
    const g = game(Object.assign({ phase: 'turn' }, over));
    const view = { you, game: g };
    const { statusMsg } = fns(view);
    check('(d) turn note — ' + label, statusMsg(g, me) === want, statusMsg(g, me));
  }
  // a substituted seat's display name (as seatPub delivers it, with the
  // " (Bot)" suffix) flows straight into the whose-turn sentence
  const g = game({ phase: 'turn', turn: 1 });
  g.seats[1] = { name: 'Slick (Bot)' };
  const view = { you: 0, game: g };
  const { statusMsg } = fns(view);
  check("(d) turn note — substituted opponent", statusMsg(g, {}) === "Slick (Bot)'s turn.", statusMsg(g, {}));
  // no turn state may carry any of the old coaching fragments
  const coaching = ['tap cards to pick your laydown', 'Or just discard', 'is playing', 'is thinking', 'draw a card', 'You are DOWN'];
  let leaked = '';
  for (const [, over, you, me] of cases) {
    const gg = game(Object.assign({ phase: 'turn' }, over));
    const { statusMsg: sm } = fns({ you, game: gg });
    const out = sm(gg, me);
    for (const frag of coaching) if (out.includes(frag)) leaked = frag + ' in "' + out + '"';
  }
  check('(d) no coaching fragment in any turn state', leaked === '', leaked);
}

/* ---- (e) arrange phase: only "Arrange your hand" for the not-yet-ready viewer ---- */
{
  const g = game({ phase: 'arrange' });
  const view = { you: 0, game: g };
  const { statusMsg } = fns(view);
  check('(e) arrange note for the not-yet-ready viewer is exactly the bare line',
    statusMsg(g, { ready: false }) === 'Arrange your hand', statusMsg(g, { ready: false }));
  check('(e) arrange note with no ready flag is the same bare line',
    statusMsg(g, {}) === 'Arrange your hand', statusMsg(g, {}));
  const out = statusMsg(g, { ready: false });
  check('(e) old arrange fragments no longer appear in that state',
    !out.includes('no clock') && !out.includes('Tap READY when you are set'), out);
  check('(e) waiting-for-others text is unchanged',
    statusMsg(g, { ready: true }) === 'Waiting for everyone to be ready…', statusMsg(g, { ready: true }));
  check('(e) old arrange sentence gone from statusMsg source, new bare form present',
    !statusSrc.includes('Arrange your hand — no clock. Tap READY when you are set.') &&
    statusSrc.includes("return me.ready ? 'Waiting for everyone to be ready…' : 'Arrange your hand';"));
}

/* ---- the old long forms are gone ---- */
check('old MINE! sentence is gone', !html.includes('is yours FREE with MINE!'));
check('old KNOCK sentence is gone', !html.includes('KNOCK to steal it'));
check('old flip sentence is gone', !html.includes('Flip card! First KNOCK takes it'));
check('new flip form present in statusMsg source', statusSrc.includes("'Flip card: ' + cardText(g.flipCard) + ' — KNOCK to go first.'"));
check('MINE! suffix gone from statusMsg source', !statusSrc.includes('MINE! takes it free'));
check('old turn coaching gone from statusMsg source',
  !statusSrc.includes('tap cards to pick your laydown') && !statusSrc.includes('Or just discard') &&
  !statusSrc.includes('is playing') && !statusSrc.includes('is thinking') &&
  !statusSrc.includes('Your turn — draw a card.') && !statusSrc.includes('You are DOWN. Play up to'));
check('whose-turn forms present in statusMsg source',
  statusSrc.includes("return 'Your turn.';") && statusSrc.includes("name(g.turn)") && statusSrc.includes("'s turn."));

/* ---- exactly one status element, exactly one writer ---- */
check('exactly one #status element in the client', (html.match(/id="status"/g) || []).length === 1);
check('exactly one writer of the status element', (html.match(/\$\('status'\)\.textContent/g) || []).length === 1);

console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
process.exit(failures ? 1 : 0);
