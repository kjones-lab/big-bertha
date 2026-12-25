#!/usr/bin/env node
/* Automated checks for the PILE-PICKER REDESIGN: the plays modal
   (single + batch) renders each legal play as a visual row — a mini
   fan of the pile's actual cards with the played card ghosted into its
   landing spot — grouped by pile owner (yours first), with the played
   card shown in the header and FACTUAL-ONLY captions (no advice, no
   point values). Server play validation/descriptors are untouched.
   Part 1 exercises the REAL playOptions/groupPlayOptions extracted
   from public/index.html; part 2 drives Chromium for DOM + geometry.
   Run: node scripts/test-picker.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');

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
function fnBody(src, sig, label) {
  const b = src.indexOf(sig);
  if (b < 0) { console.error('FAIL: ' + label + ' not found'); process.exit(1); }
  const next = src.indexOf('\nfunction ', b + sig.length);
  return src.slice(b, next < 0 ? undefined : next);
}

/* ================= Part 1: extracted option logic ================= */
const consts = `
const SUIT_GLYPH = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK_LABEL = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
const rankLabel = r => RANK_LABEL[r] || String(r);
`;
const selmsg = block(html, '/* SELMSG-BEGIN', '/* SELMSG-END */', 'SELMSG');
const pickerSrc = block(html, '/* PICKER-BEGIN', '/* PICKER-END */', 'PICKER');
const { playOptions, groupPlayOptions } = new Function(consts + selmsg + pickerSrc + '\nreturn { playOptions, groupPlayOptions };')();

const C = (id, rank, suit, joker = false) => ({ id, rank, suit, joker });
const E = (rank, suit, as, joker = false) => ({ rank, suit, joker, as: as === undefined ? rank : as, moves: 0, locked: false });
const JE = as => ({ rank: 0, suit: 'j', joker: true, as, moves: 0, locked: false });
const setPile = (id, owner, rank, n) => ({ id, owner, type: 'set', rank, suit: undefined, entries: Array.from({ length: n }, (_, i) => E(rank, ['s', 'h', 'd', 'c'][i % 4])) });
const runPile = (id, owner, suit, entries) => ({ id, owner, type: 'run', suit, entries });
const SEATS = [{ name: 'Kyle' }, { name: 'Betsy Bear' }, { name: 'Toothless Darryl' }, { name: 'Billy Bob' }];
const allCaptions = [];
const track = opts => { opts.forEach(o => allCaptions.push(o.caption)); return opts; };

/* (a) joker onto a 3-card set of 5s: ghost last, "the fourth 5" */
{
  const pile = setPile(11, 1, 5, 3);
  const g = { piles: [pile], seats: SEATS };
  const opts = track(playOptions(g, C(1, 0, 'j', true), [{ cardId: 1, pileId: 11, kind: 'set-add' }]));
  check('(a) set-add yields exactly one option', opts.length === 1);
  check('(a) caption: "Set of 5s — Joker plays as the fourth 5"', opts[0].caption === 'Set of 5s — Joker plays as the fourth 5', opts[0].caption);
  check('(a) fan is the 3 real cards + ghost at the end', opts[0].fan.length === 4 && opts[0].fan[3].ghost === true && opts[0].fan.slice(0, 3).every(it => it.e && !it.ghost));
  check('(a) the descriptor sent is the server\'s own object', opts[0].play.kind === 'set-add' && opts[0].play.pileId === 11);
}
/* (b) face-rank and ace sets use the article form */
{
  const g = { piles: [setPile(12, 1, 12, 3), setPile(13, 2, 1, 3)], seats: SEATS };
  const opts = track(playOptions(g, C(1, 0, 'j', true), [
    { cardId: 1, pileId: 12, kind: 'set-add' }, { cardId: 1, pileId: 13, kind: 'set-add' },
  ]));
  check('(b) caption: "Set of Qs — Joker plays as a Q"', opts[0].caption === 'Set of Qs — Joker plays as a Q', opts[0].caption);
  check('(b) caption: "Set of As — Joker plays as an A"', opts[1].caption === 'Set of As — Joker plays as an A', opts[1].caption);
}
/* (c) natural set-add + a grown set's ordinal */
{
  const g = { piles: [setPile(14, 0, 5, 3), setPile(15, 0, 5, 5)], seats: SEATS };
  const nat = track(playOptions(g, C(2, 5, 's'), [{ cardId: 2, pileId: 14, kind: 'set-add' }]));
  check('(c) caption: "Set of 5s — adds your 5♠"', nat[0].caption === 'Set of 5s — adds your 5♠', nat[0].caption);
  const grown = track(playOptions(g, C(1, 0, 'j', true), [{ cardId: 1, pileId: 15, kind: 'set-add' }]));
  check('(c) a joker joining a 5-card set is "the sixth 5"', grown[0].caption === 'Set of 5s — Joker plays as the sixth 5', grown[0].caption);
  check('(c) grown fan has 6 slots, ghost last', grown[0].fan.length === 6 && grown[0].fan[5].ghost === true);
}
/* (d/e) run-extend ghost ends + captions */
{
  const pile = runPile(16, 1, 's', [5, 6, 7, 8].map(r => E(r, 's')));
  const g = { piles: [pile], seats: SEATS };
  const low = track(playOptions(g, C(3, 4, 's'), [{ cardId: 3, pileId: 16, kind: 'run-extend', as: 4 }]));
  check('(d) low-end extend: ghost FIRST in the fan', low[0].fan[0].ghost === true && low[0].fan.length === 5);
  check('(d) caption: "Run of ♠ — adds the 4♠ at the low end"', low[0].caption === 'Run of ♠ — adds the 4♠ at the low end', low[0].caption);
  const high = track(playOptions(g, C(4, 9, 's'), [{ cardId: 4, pileId: 16, kind: 'run-extend', as: 9 }]));
  check('(e) high-end extend: ghost LAST in the fan', high[0].fan[4].ghost === true && high[0].fan.length === 5);
  check('(e) caption: "Run of ♠ — adds the 9♠ at the high end"', high[0].caption === 'Run of ♠ — adds the 9♠ at the high end', high[0].caption);
}
/* (f) joker into a run names the exact card it represents */
{
  const pile = runPile(17, 2, 'h', [5, 6, 7, 8].map(r => E(r, 'h')));
  const g = { piles: [pile], seats: SEATS };
  const hi = track(playOptions(g, C(1, 0, 'j', true), [{ cardId: 1, pileId: 17, kind: 'run-extend', as: 9 }]));
  check('(f) caption: "Run of ♥ — Joker plays as the 9♥"', hi[0].caption === 'Run of ♥ — Joker plays as the 9♥', hi[0].caption);
  check('(f) high-end joker: ghost last', hi[0].fan[4].ghost === true);
  const lo = track(playOptions(g, C(1, 0, 'j', true), [{ cardId: 1, pileId: 17, kind: 'run-extend', as: 4 }]));
  check('(f) caption: "Run of ♥ — Joker plays as the 4♥"', lo[0].caption === 'Run of ♥ — Joker plays as the 4♥', lo[0].caption);
  check('(f) low-end joker: ghost first', lo[0].fan[0].ghost === true);
  const aceRun = runPile(18, 2, 'd', [10, 11, 12, 13].map(r => E(r, 'd')));
  const g2 = { piles: [aceRun], seats: SEATS };
  const ace = track(playOptions(g2, C(1, 0, 'j', true), [{ cardId: 1, pileId: 18, kind: 'run-extend', as: 14 }]));
  check('(f) caption: joker as the high ace — "Run of ♦ — Joker plays as the A♦"', ace[0].caption === 'Run of ♦ — Joker plays as the A♦', ace[0].caption);
}
/* (g) run-replace: ghost in the joker's slot, freed joker at its new end */
{
  const pile = runPile(19, 2, 's', [E(6, 's'), JE(7), E(8, 's'), E(9, 's')]);
  const g = { piles: [pile], seats: SEATS };
  const opts = track(playOptions(g, C(5, 7, 's'), [{ cardId: 5, pileId: 19, kind: 'run-replace', jokerId: 70, jokerNewAsOptions: [5, 10] }]));
  check('(g) one option per joker landing spot', opts.length === 2 && opts[0].play.jokerNewAs === 5 && opts[1].play.jokerNewAs === 10);
  check('(g) each caption names the card the joker becomes and the end it takes',
    opts[0].caption === 'Run of ♠ — Joker becomes the 5♠ — low end' &&
    opts[1].caption === 'Run of ♠ — Joker becomes the 10♠ — high end',
    opts.map(o => o.caption).join(' | '));
  const fan5 = opts[0].fan, fan10 = opts[1].fan;
  check('(g) joker-to-low fan: [moved joker, 6, GHOST, 8, 9]',
    fan5.length === 5 && fan5[0].moved === true && fan5[0].e.joker === true && fan5[1].e.rank === 6 && fan5[2].ghost === true && fan5[3].e.rank === 8 && fan5[4].e.rank === 9,
    JSON.stringify(fan5.map(it => it.ghost ? 'G' : it.moved ? 'J!' : it.e.joker ? 'J' : it.e.rank)));
  check('(g) joker-to-high fan: [6, GHOST, 8, 9, moved joker]',
    fan10.length === 5 && fan10[0].e.rank === 6 && fan10[1].ghost === true && fan10[2].e.rank === 8 && fan10[3].e.rank === 9 && fan10[4].moved === true && fan10[4].e.joker === true,
    JSON.stringify(fan10.map(it => it.ghost ? 'G' : it.moved ? 'J!' : it.e.joker ? 'J' : it.e.rank)));
}
/* (h) ace replacing an end joker */
{
  const pile = runPile(20, 1, 's', [JE(1), E(2, 's'), E(3, 's'), E(4, 's')]);
  const g = { piles: [pile], seats: SEATS };
  const opts = track(playOptions(g, C(6, 1, 's'), [{ cardId: 6, pileId: 20, kind: 'run-replace', jokerId: 71, jokerNewAsOptions: [5] }]));
  check('(h) ace replace: ghost in the as-1 slot, freed joker appended at 5',
    opts.length === 1 && opts[0].fan.length === 5 && opts[0].fan[0].ghost === true && opts[0].fan[4].moved === true,
    JSON.stringify(opts[0].fan.map(it => it.ghost ? 'G' : it.moved ? 'J!' : it.e.rank)));
  check('(h) single legal landing: the caption states the forced move',
    opts[0].caption === 'Run of ♠ — replaces the Joker — Joker moves to the 5♠', opts[0].caption);
}
/* (i) grouping: viewer's piles first, then owners in seat order */
{
  const g = {
    piles: [setPile(21, 2, 5, 3), setPile(22, 0, 9, 3), setPile(23, 1, 5, 3), setPile(24, 2, 9, 3)],
    seats: SEATS,
  };
  const opts = playOptions(g, C(1, 0, 'j', true), [21, 22, 23, 24].map(pileId => ({ cardId: 1, pileId, kind: 'set-add' })));
  const groups = groupPlayOptions(g, 0, opts);
  check('(i) groups ordered: you, then seat order', groups.map(x => x.owner).join(',') === '0,1,2', groups.map(x => x.owner).join(','));
  check('(i) labels: YOUR PILES / owner names', groups[0].label === 'YOUR PILES' && groups[1].label === "Betsy Bear's piles" && groups[2].label === "Toothless Darryl's piles",
    groups.map(x => x.label).join(' | '));
  check('(i) options stay with their owner', groups[2].options.length === 2 && groups[0].options.length === 1);
}
/* (j) captions are factual only — no points, no advice */
check('(j) no caption mentions points or advice', allCaptions.length >= 12 && allCaptions.every(c => !/pts|points|stuck|recommend|careful|beware/i.test(c)),
  allCaptions.length + ' captions swept');

/* ================= Source assertions ================= */
check('shared row renderer exists and both modals use it',
  html.includes('function buildPlayRow') &&
  fnBody(html, 'function renderPlays', 'renderPlays').includes('buildPlayRow') &&
  fnBody(html, 'function renderBatchPlays', 'renderBatchPlays').includes('buildPlayRow'));
check('both modals group via groupPlayOptions + appendPlayGroups',
  fnBody(html, 'function renderPlays', 'renderPlays').includes('appendPlayGroups') &&
  fnBody(html, 'function renderBatchPlays', 'renderBatchPlays').includes('appendPlayGroups'));
check('single header shows the played card at hero size with its name',
  fnBody(html, 'function renderPlays', 'renderPlays').includes('playsHead') &&
  fnBody(html, 'function playsHead', 'playsHead').includes("cardEl(card, { hero: true })") &&
  fnBody(html, 'function renderPlays', 'renderPlays').includes('"You\'re playing your " + bbCardName(card)'));
check('batch sections show a mini card visual + name per card',
  fnBody(html, 'function renderBatchPlays', 'renderBatchPlays').includes("head.className = 'batchhead'") &&
  fnBody(html, 'function renderBatchPlays', 'renderBatchPlays').includes('cardEl(sec.card, { mini: true })') &&
  fnBody(html, 'function renderBatchPlays', 'renderBatchPlays').includes("'Your ' + bbCardName(sec.card)"));
check('hero size is ~44x62 in CSS', /\.card\.hero\{width:44px; height:62px/.test(html));
check('ghost styling: dashed gold outline, translucent gold fill',
  /\.card\.ghost\{[^}]*border:2px dashed #d99a16/.test(html) && /\.card\.ghost\{[^}]*background:rgba\(245,185,33,\.20\)/.test(html) &&
  html.includes("d.className = 'card mini ghost';"));
check("own-pile rows are gold-tinted", /\.playrow\.own\{[^}]*background:#fff6da/.test(html) && /\.playrow\.own\{[^}]*border-color:#c9a227/.test(html));
check('old text-button picker is gone (no playLabels, no "Add to" buttons)',
  !html.includes('function playLabels') && !html.includes("'Add to '") && !html.includes('Extend '));
check('titles kept: single + batch', html.includes("$('playsTitle').textContent = 'Play this card where?';") && html.includes("$('playsTitle').textContent = 'Play these cards where?';"));
check('no-play presentation (single): user message is the title, old sentence gone; batch note unchanged',
  html.includes("$('playsTitle').textContent = \"There isn't any plays on the board for this card\";") &&
  !html.includes('That card does not play on any pile right now.') &&
  html.includes('No legal play for this card right now — it will be left out of this batch.'));
check('batch chosen-row state is the .sel row class (not a gold button)',
  fnBody(html, 'function renderBatchPlays', 'renderBatchPlays').includes("row.classList.add('sel')") &&
  /\.playrow\.sel\{[^}]*outline:3px solid var\(--gold\)/.test(html));
check('client marker bumped for this build', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));

/* ================= Part 2: Chromium DOM + geometry ================= */
const PUB = path.join(root, 'public');
const TYPES = { '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(PUB, p);
  if (!f.startsWith(PUB) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

const FIXTURE = `
  const C = (id, rank, suit, joker) => ({ id, rank, suit, joker: !!joker });
  const E = (rank, suit, as) => ({ rank, suit, joker: false, as: as === undefined ? rank : as, moves: 0, locked: false });
  const JE = as => ({ rank: 0, suit: 'j', joker: true, as, moves: 0, locked: false });
  const seat = name => ({ name, rank: 0, count: 11, down: true, connected: true, isBot: false, tag: null, total: 0, roundScores: [], substituted: false, booted: false });
  const PILES = [
    { id: 11, owner: 0, ownerName: 'Kyle', type: 'set', rank: 5, suit: undefined, entries: [E(5, 'h'), E(5, 'c'), E(5, 'd')] },
    { id: 12, owner: 1, ownerName: 'Betsy Bear', type: 'set', rank: 12, suit: undefined, entries: [E(12, 's'), E(12, 'h'), E(12, 'd')] },
    { id: 13, owner: 1, ownerName: 'Betsy Bear', type: 'run', suit: 's', entries: [E(5, 's'), E(6, 's'), E(7, 's'), E(8, 's')] },
    { id: 14, owner: 2, ownerName: 'Toothless Darryl', type: 'run', suit: 's', entries: [E(6, 's'), JE(7), E(8, 's'), E(9, 's')] },
  ];
  window.__game = {
    round: 3, maxRound: 7, contract: '2 runs of 4', phase: 'turn', turn: 0, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
    deckCount: 41, discardTop: null, discardLive: false, flipCard: null,
    lastDiscard: null, lastDiscardKind: null, lastDiscardTaker: null, window: null,
    seats: ['Kyle', 'Betsy Bear', 'Toothless Darryl', 'Billy Bob'].map(seat),
    piles: PILES,
    myHand: [C(101, 0, 'j', true), C(102, 4, 's'), C(103, 7, 's'), C(104, 9, 's')],
  };
  window.__setView = () => { view = { mode: 'single', you: 0, game: window.__game }; };
  window.__fanTokens = row => [...row.querySelector('.playfan').children].map(el =>
    el.classList.contains('ghost') ? 'G' : el.classList.contains('joker') ? 'J' : el.querySelector('.tl').childNodes[0].textContent);
  window.__rows = () => [...document.querySelectorAll('#playsBody .playrow')];
  window.__caps = () => window.__rows().map(r => r.querySelector('.playcap').textContent);
  window.__groups = () => [...document.querySelectorAll('#playsBody .playgroup')].map(e => e.textContent);
`;

(async () => {
  const { chromium } = require('/home/hatch/workspace/dev-tools/node_modules/playwright');
  await new Promise(r => server.listen(8997, '127.0.0.1', r));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:8997/', { waitUntil: 'load' });
    await page.waitForTimeout(400);
    await page.evaluate(FIXTURE);
    await page.evaluate(() => { window.__setView(); window.__sent = []; window.send = o => window.__sent.push(o); });

    /* single flow: joker with two set-adds */
    await page.evaluate(() => renderPlays({ cardId: 101, plays: [
      { cardId: 101, pileId: 11, kind: 'set-add' }, { cardId: 101, pileId: 12, kind: 'set-add' },
    ] }));
    let d = await page.evaluate(() => ({
      on: document.querySelector('#ovlPlays').classList.contains('on'),
      title: document.querySelector('#playsTitle').textContent,
      heroW: document.querySelector('#playsBody .playshead .card').getBoundingClientRect().width,
      heroH: document.querySelector('#playsBody .playshead .card').getBoundingClientRect().height,
      heroJoker: document.querySelector('#playsBody .playshead .card').classList.contains('joker'),
      headTxt: document.querySelector('#playsBody .phtxt').textContent,
      groups: window.__groups(), caps: window.__caps(),
      fans: window.__rows().map(r => window.__fanTokens(r)),
      ownFlags: window.__rows().map(r => r.classList.contains('own')),
    }));
    check('DOM single: modal opens with the kept title', d.on && d.title === 'Play this card where?');
    check('DOM single: header shows the played Joker at hero size (~44x62)',
      d.heroJoker && Math.abs(d.heroW - 44) <= 1 && Math.abs(d.heroH - 62) <= 1, d.heroW + 'x' + d.heroH);
    check('DOM single: header text names the card', d.headTxt === "You're playing your Joker.", d.headTxt);
    check('DOM single: groups own-first with owner labels', d.groups.join('|') === "YOUR PILES|Betsy Bear's piles", d.groups.join('|'));
    check('DOM single: captions match the approved forms',
      d.caps.join('|') === 'Set of 5s — Joker plays as the fourth 5|Set of Qs — Joker plays as a Q', d.caps.join('|'));
    check('DOM single: ghost is the last fan card in both rows', d.fans.every(f => f[f.length - 1] === 'G' && f.length === 4), JSON.stringify(d.fans));
    check('DOM single: only the viewer\'s own row is gold-tinted', d.ownFlags.join(',') === 'true,false', d.ownFlags.join(','));

    /* click a row: the server's descriptor goes out verbatim, modal closes */
    await page.click('#playsBody .playrow >> nth=1');
    d = await page.evaluate(() => ({ sent: window.__sent, on: document.querySelector('#ovlPlays').classList.contains('on') }));
    check('DOM single: tapping a row sends pilePlay with the chosen descriptor and closes',
      d.sent.length === 1 && d.sent[0].t === 'act' && d.sent[0].a === 'pilePlay' && d.sent[0].play.pileId === 12 && d.sent[0].play.kind === 'set-add' && !d.on,
      JSON.stringify(d.sent));

    /* run-extend ends */
    await page.evaluate(() => renderPlays({ cardId: 102, plays: [{ cardId: 102, pileId: 13, kind: 'run-extend', as: 4 }] }));
    d = await page.evaluate(() => ({ fan: window.__fanTokens(window.__rows()[0]), cap: window.__caps()[0] }));
    check('DOM low-end extend: ghost first, caption names the low end',
      d.fan[0] === 'G' && d.fan.length === 5 && d.cap === 'Run of ♠ — adds the 4♠ at the low end', JSON.stringify(d));
    await page.evaluate(() => renderPlays({ cardId: 104, plays: [{ cardId: 104, pileId: 13, kind: 'run-extend', as: 9 }] }));
    d = await page.evaluate(() => ({ fan: window.__fanTokens(window.__rows()[0]), cap: window.__caps()[0] }));
    check('DOM high-end extend: ghost last, caption names the high end',
      d.fan[d.fan.length - 1] === 'G' && d.cap === 'Run of ♠ — adds the 9♠ at the high end', JSON.stringify(d));

    /* run-replace: ghost in the joker slot, freed joker at the chosen end */
    await page.evaluate(() => renderPlays({ cardId: 103, plays: [{ cardId: 103, pileId: 14, kind: 'run-replace', jokerId: 70, jokerNewAsOptions: [5, 10] }] }));
    d = await page.evaluate(() => ({ fans: window.__rows().map(r => window.__fanTokens(r)), caps: window.__caps() }));
    check('DOM replace: two rows, ghost sits in the joker slot in both',
      d.fans.length === 2 && d.fans[0].join(',') === 'J,6,G,8,9' && d.fans[1].join(',') === '6,G,8,9,J', JSON.stringify(d.fans));
    check('DOM replace: each row\'s caption names the joker\'s destination',
      d.caps.join('|') === 'Run of ♠ — Joker becomes the 5♠ — low end|Run of ♠ — Joker becomes the 10♠ — high end', d.caps.join('|'));
    await page.click('#playsBody .playrow >> nth=0');
    d = await page.evaluate(() => ({ sent: window.__sent[window.__sent.length - 1] }));
    check('DOM replace: the chosen joker landing rides the descriptor (jokerNewAs 5)',
      d.sent.a === 'pilePlay' && d.sent.play.kind === 'run-replace' && d.sent.play.jokerId === 70 && d.sent.play.jokerNewAs === 5, JSON.stringify(d.sent));

    /* no-plays single flow: only the user message, the card picture, Cancel */
    await page.evaluate(() => renderPlays({ cardId: 102, plays: [] }));
    d = await page.evaluate(() => {
      const modal = document.querySelector('#ovlPlays .modal');
      const pic = document.querySelector('#playsBody .playshead .card');
      return {
        on: document.querySelector('#ovlPlays').classList.contains('on'),
        title: document.querySelector('#playsTitle').textContent,
        modalText: modal.textContent,
        cardInBody: !!pic,
        heroW: pic ? pic.getBoundingClientRect().width : 0,
        heroH: pic ? pic.getBoundingClientRect().height : 0,
        rows: window.__rows().length,
        cancelPresent: !!document.querySelector('#btnCancelPlays'),
      };
    });
    check('DOM no-plays: modal opens with the user message as the heading, nothing else as title',
      d.on && d.title === "There isn't any plays on the board for this card", d.title);
    check('DOM no-plays: the exact sentence is present and the card picture is rendered at hero size',
      d.modalText.includes("There isn't any plays on the board for this card") && d.cardInBody &&
      Math.abs(d.heroW - 44) <= 1 && Math.abs(d.heroH - 62) <= 1, JSON.stringify(d));
    check('DOM no-plays: no option rows, Cancel button present',
      d.rows === 0 && d.cancelPresent, JSON.stringify(d));
    check('DOM no-plays: the old picker texts are absent from the modal',
      !d.modalText.includes('Play this card where?') && !d.modalText.includes("You're playing your") &&
      !d.modalText.includes('does not play on any pile'), d.modalText.slice(0, 140));
    await page.click('#btnCancelPlays');
    d = await page.evaluate(() => ({ on: document.querySelector('#ovlPlays').classList.contains('on') }));
    check('DOM no-plays: Cancel closes the modal', d.on === false);

    /* has-plays single flow right after: completely unchanged */
    await page.evaluate(() => renderPlays({ cardId: 102, plays: [{ cardId: 102, pileId: 13, kind: 'run-extend', as: 4 }] }));
    d = await page.evaluate(() => ({
      title: document.querySelector('#playsTitle').textContent,
      rows: window.__rows().length,
      headTxt: document.querySelector('#playsBody .phtxt').textContent,
    }));
    check('DOM has-plays (after no-plays): title, header line and option rows unchanged',
      d.title === 'Play this card where?' && d.rows === 1 && d.headTxt === "You're playing your 4♠.", JSON.stringify(d));

    /* batch flow: shared rows, pre-choice, confirm gating, ordered send */
    await page.evaluate(() => { window.__sent = []; renderBatchPlays({ ids: [101, 102], results: {
      101: [{ cardId: 101, pileId: 11, kind: 'set-add' }],
      102: [{ cardId: 102, pileId: 13, kind: 'run-extend', as: 4 }, { cardId: 102, pileId: 12, kind: 'set-add' }],
    } }); });
    d = await page.evaluate(() => ({
      title: document.querySelector('#playsTitle').textContent,
      heads: [...document.querySelectorAll('#playsBody .batchhead')].map(h => h.querySelector('.batchname').textContent.trim()),
      headMinis: [...document.querySelectorAll('#playsBody .batchhead .card')].map(c => c.classList.contains('joker')),
      rows: window.__rows().length,
      selFlags: window.__rows().map(r => r.classList.contains('sel')),
      confirmDisabled: document.querySelector('#btnConfirmPlays').disabled,
      caps: window.__caps(),
    }));
    check('DOM batch: title + per-card headers with mini card visuals',
      d.title === 'Play these cards where?' && d.heads.join('|') === 'Your Joker|Your 4♠' && d.headMinis.join(',') === 'true,false', JSON.stringify(d));
    check('DOM batch: rows come from the shared renderer (3 rows, grouped)',
      d.rows === 3 && d.caps[0] === 'Set of 5s — Joker plays as the fourth 5', JSON.stringify(d.caps));
    check('DOM batch: the single-option card is pre-chosen; confirm waits for the other card',
      d.selFlags.join(',') === 'true,false,false' && d.confirmDisabled === true, JSON.stringify(d.selFlags));
    await page.click('#playsBody .playrow >> nth=1');
    d = await page.evaluate(() => ({ confirmDisabled: document.querySelector('#btnConfirmPlays').disabled }));
    check('DOM batch: choosing the second card enables CONFIRM PLAYS', d.confirmDisabled === false);
    await page.click('#btnConfirmPlays');
    d = await page.evaluate(() => ({ sent: window.__sent, on: document.querySelector('#ovlPlays').classList.contains('on') }));
    check('DOM batch: confirm sends pilePlays in selection order and closes',
      d.sent.length === 1 && d.sent[0].a === 'pilePlays' && d.sent[0].plays.length === 2 &&
      d.sent[0].plays[0].pileId === 11 && d.sent[0].plays[1].pileId === 13 && d.sent[0].plays[1].as === 4 && !d.on,
      JSON.stringify(d.sent));

    /* batch flow with a two-way joker replace: the placement is an
       inline per-card choice and CONFIRM stays gated until it is made */
    await page.evaluate(() => { window.__sent = []; renderBatchPlays({ ids: [101, 103], results: {
      101: [{ cardId: 101, pileId: 11, kind: 'set-add' }],
      103: [{ cardId: 103, pileId: 14, kind: 'run-replace', jokerId: 70, jokerNewAsOptions: [5, 10] }],
    } }); });
    d = await page.evaluate(() => ({
      rows: window.__rows().length, caps: window.__caps(),
      confirmDisabled: document.querySelector('#btnConfirmPlays').disabled,
    }));
    check('DOM batch replace: two placement rows for the replace card, captions name both ends',
      d.rows === 3 && d.caps[1] === 'Run of ♠ — Joker becomes the 5♠ — low end' && d.caps[2] === 'Run of ♠ — Joker becomes the 10♠ — high end',
      JSON.stringify(d.caps));
    check('DOM batch replace: CONFIRM gated until the placement is chosen', d.confirmDisabled === true);
    await page.click('#playsBody .playrow >> nth=2');
    d = await page.evaluate(() => ({ confirmDisabled: document.querySelector('#btnConfirmPlays').disabled }));
    check('DOM batch replace: choosing the high-end placement enables CONFIRM', d.confirmDisabled === false);
    await page.click('#btnConfirmPlays');
    d = await page.evaluate(() => ({ sent: window.__sent }));
    check('DOM batch replace: the sent batch carries the chosen jokerNewAs (10)',
      d.sent.length === 1 && d.sent[0].a === 'pilePlays' && d.sent[0].plays.length === 2 &&
      d.sent[0].plays[1].kind === 'run-replace' && d.sent[0].plays[1].jokerNewAs === 10,
      JSON.stringify(d.sent));

    /* long option list: modal scrolls internally, rows never overflow */
    await page.evaluate(() => {
      const many = [];
      for (let i = 0; i < 8; i++) many.push({ id: 30 + i, owner: i % 4, ownerName: window.__game.seats[i % 4].name, type: 'set', rank: 2 + i, suit: undefined,
        entries: [0, 1, 2].map(k => ({ rank: 2 + i, suit: ['s', 'h', 'd'][k], joker: false, as: 2 + i, moves: 0, locked: false })) });
      many.push({ id: 40, owner: 1, ownerName: 'Betsy Bear', type: 'run', suit: 'c', entries: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(r => ({ rank: r, suit: 'c', joker: false, as: r, moves: 0, locked: false })) });
      window.__game.piles = many;
      renderPlays({ cardId: 101, plays: many.map(p => p.type === 'set'
        ? { cardId: 101, pileId: p.id, kind: 'set-add' }
        : { cardId: 101, pileId: p.id, kind: 'run-extend', as: 13 }) });
    });
    d = await page.evaluate(() => {
      const modal = document.querySelector('#ovlPlays .modal');
      const rows = window.__rows().map(r => {
        const rr = r.getBoundingClientRect(), fan = r.querySelector('.playfan');
        const last = fan.lastElementChild.getBoundingClientRect();
        return { overflow: r.scrollWidth - r.clientWidth, fanRight: last.right - rr.right };
      });
      return { rows: rows.length, modalScroll: modal.scrollHeight - modal.clientHeight,
        maxOverflow: Math.max(...rows.map(r => r.overflow)), maxFanOver: Math.max(...rows.map(r => r.fanRight)) };
    });
    check('DOM long list: 9 options render', d.rows === 9, 'rows=' + d.rows);
    check('DOM long list: the modal scrolls internally', d.modalScroll > 10, 'scrollable by ' + d.modalScroll + 'px');
    check('DOM long list: no row overflows horizontally at 390px (incl. the 12-card run fan)',
      d.maxOverflow <= 1 && d.maxFanOver <= 1, JSON.stringify(d));
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERROR', e); process.exit(1); });
