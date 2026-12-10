#!/usr/bin/env node
/* Joker move-count badge on board RUN jokers.
   Board jokers in runs have a 3-moves-per-round budget (a move = the
   natural card replacing the joker; at 3 the joker locks, rendered
   upside down with the red lock badge). The move count was tracked in
   state and sent in the view (pile entries carry moves/locked) but only
   rendered when moves > 0, so a FRESH joker (0/3) showed nothing — the
   user laid down next to one and could not tell it from a 2/3.
   The fix: every unlocked run joker renders a "N/3" badge (0/3, 1/3,
   2/3), pinned inside the card's TOP-RIGHT corner — since the column
   redesign the top strip is the part of a covered card that is always
   exposed (the badge used to sit bottom-right, back when piles fanned
   horizontally); locked jokers keep the lock treatment alone, with
   the lock badge likewise landing in the exposed strip; set jokers
   never get a badge (they never move).
   Checks: source pins + Playwright DOM/geometry (badge texts in the
   board minis and the full-screen viewer, column visibility via
   elementFromPoint, and pile/board geometry identical with and
   without the badge). Run: node scripts/test-jokermoves.js */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('/home/hatch/workspace/dev-tools/node_modules/playwright');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}

/* ---------- source pins ---------- */
const expr = "moves: e.joker && p.type === 'run' && !e.locked ? e.moves + '/3' : ''";
check('board + viewer both render the badge from the run-joker moves expression', html.split(expr).length - 1 === 2,
  'occurrences=' + (html.split(expr).length - 1));
check('the old moves>0 gate is gone (a fresh 0/3 joker must show its badge)', !html.includes('e.moves > 0'));
check('the badge text is the plain "N/3" form (no ↻ prefix)', !html.includes('↻'));
check('cardEl still builds the badge as a .movetag element', html.includes("t.className = 'movetag'; t.textContent = opts.moves;"));
check('badge CSS pins it inside the card top-right, in the exposed strip (z-index)',
  /\.movetag\{[^}]*top:2px; right:2px;[^}]*z-index:4;/.test(html));
check('board-mini badge override keeps it inside the 40x56 card',
  /#boardwrap \.movetag\{font-size:9px; top:2px; right:2px;/.test(html));
check('viewer badge is sized up for the 54x76 cards',
  /#boardBigBody \.movetag\{font-size:11px;/.test(html));
check('locked badge lands in the exposed strip at both board sites (local bottom-left + counter-rotation)',
  /#boardwrap \.card\.lockedj \.lockbadge\{top:auto; right:auto; left:2px; bottom:2px; transform:rotate\(180deg\);/.test(html) &&
  /#boardBigBody \.card\.lockedj \.lockbadge\{top:auto; right:auto; left:2px; bottom:2px; transform:rotate\(180deg\);/.test(html));
check('the view payload already carried moves (no server change needed)',
  serverSrc.includes('moves: e.moves, locked: e.moves >= 3'));
check('client marker bumped for this build', html.includes('bertha-client: select-laydown-v25-jokerpick'));
check('service-worker cache bumped to bertha-shell-v26', sw.includes("const CACHE = 'bertha-shell-v26';"));

/* ---------- DOM / geometry ---------- */
const PUB = path.join(ROOT, 'public');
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
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const E = (rank, suit, as) => ({ rank, suit, joker: false, as: as === undefined ? rank : as, moves: 0, locked: false });
  const JE = (as, moves, locked) => ({ rank: 0, suit: 'j', joker: true, as, moves: moves || 0, locked: !!locked });
  const pile = (owner, type, entries, extra) => Object.assign({ owner, type, entries }, extra || {});
  const seat = (name, count, down, isBot, extra) => Object.assign({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [], substituted: false }, extra || {});
  const NAMES = ['Kyle', 'Pam the Hammer', 'Toothless Darryl', 'Billy Bob'];
  const baseGame = (over) => Object.assign({
    round: 2, maxRound: 7, contract: 'a set of 3 + a run of 4', phase: 'turn', turn: 1, stage: 'act',
    playsLeft: 3, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 3,
    deckCount: 41, discardTop: C(900, 5, 'h'), discardLive: true, flipCard: null,
    lastDiscard: C(900, 5, 'h'), lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
    seats: NAMES.map((n, i) => seat(n, 11, i < 2, i !== 0)),
    piles: [], myHand: [C(1, 9, 'd'), C(2, 13, 'c')],
  }, over || {});
  window.__setState = (game, mode) => { view = { mode: mode || 'single', you: 0, game }; selected = new Set(); show('scr-game'); renderGame(); };
  window.__baseGame = baseGame; window.__pile = pile; window.__E = E; window.__JE = JE;
  window.__jokers = (rootSel) => [...document.querySelectorAll(rootSel + ' .card.joker')].map(card => {
    const pileEl = card.closest('.pile');
    const tag = card.querySelector('.movetag');
    return {
      pileType: pileEl ? (pileEl.classList.contains('run') ? 'run' : 'set') : '?',
      locked: card.classList.contains('lockedj'),
      lockBadge: !!card.querySelector('.lockbadge'),
      tag: tag ? tag.textContent : null,
      tagFont: tag ? getComputedStyle(tag).fontSize : null,
    };
  });
`;

(async () => {
  await new Promise(r => server.listen(8987, '127.0.0.1', r));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:8987/', { waitUntil: 'load' });
    await page.waitForTimeout(500);
    await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
    await page.evaluate(FIXTURE);

    /* ----- badge texts: board minis ----- */
    await page.evaluate(() => {
      const { __baseGame: bg, __pile: P, __E: E, __JE: JE } = window;
      window.__setState(bg({
        piles: [
          P(0, 'run', [E(5, 'h'), E(6, 'h'), JE(7, 0), E(8, 'h')]),              // fresh joker -> 0/3
          P(1, 'run', [E(9, 's'), JE(10, 1), E(11, 's'), E(12, 's')]),           // 1/3
          P(2, 'run', [E(2, 'd'), E(3, 'd'), JE(4, 2), E(5, 'd')]),              // 2/3
          P(3, 'run', [E(10, 'c'), JE(11, 3, true), E(12, 'c'), E(13, 'c')]),    // locked -> no badge
          P(0, 'set', [E(9, 's'), E(9, 'h'), JE(9, 0)]),                          // set joker -> never
          P(1, 'set', [E(4, 's'), JE(4, 2), E(4, 'd')]),                          // set joker at 2 -> never
        ],
      }));
    });
    const board = await page.evaluate(() => window.__jokers('#board'));
    const runTags = board.filter(j => j.pileType === 'run' && !j.locked).map(j => j.tag).sort();
    check('board: run jokers at moves 0/1/2 render "0/3", "1/3", "2/3"',
      JSON.stringify(runTags) === JSON.stringify(['0/3', '1/3', '2/3']), JSON.stringify(board));
    const lockedJ = board.find(j => j.pileType === 'run' && j.locked);
    check('board: the moves=3 run joker renders locked (upside down + lock badge) with NO "3/3" badge',
      !!lockedJ && lockedJ.lockBadge && lockedJ.tag === null, JSON.stringify(lockedJ));
    const setJs = board.filter(j => j.pileType === 'set');
    check('board: set jokers never get a badge (moves 0 and 2 staged)',
      setJs.length === 2 && setJs.every(j => j.tag === null), JSON.stringify(setJs));
    check('board: exactly 3 move badges exist on the whole board',
      board.filter(j => j.tag !== null).length === 3);

    /* ----- badge texts: full-screen viewer ----- */
    await page.click('#btnBoard');
    const big = await page.evaluate(() => window.__jokers('#boardBigBody'));
    const bigRunTags = big.filter(j => j.pileType === 'run' && !j.locked).map(j => j.tag).sort();
    check('viewer: run jokers show the same "0/3", "1/3", "2/3" badges',
      JSON.stringify(bigRunTags) === JSON.stringify(['0/3', '1/3', '2/3']), JSON.stringify(big));
    const bigLocked = big.find(j => j.pileType === 'run' && j.locked);
    check('viewer: locked run joker keeps the lock treatment alone',
      !!bigLocked && bigLocked.lockBadge && bigLocked.tag === null);
    check('viewer: set jokers have no badge there either',
      big.filter(j => j.pileType === 'set').every(j => j.tag === null));
    const bigTag = big.find(j => j.tag === '1/3');
    check('viewer: badge is sized up (11px vs the 9px board mini)',
      !!bigTag && bigTag.tagFont === '11px', bigTag && bigTag.tagFont);
    await page.click('#btnCloseBoard');

    /* ----- column geometry: badge visible mid-column, zero layout effect ----- */
    const stageCol = (withJoker) => page.evaluate((wj) => {
      const { __baseGame: bg, __pile: P, __E: E, __JE: JE } = window;
      const mid = wj ? JE(7, 1) : E(7, 'h');
      window.__setState(bg({
        round: wj ? 3 : 4, // a fresh round each time, so the grow-only ratchet resets and heights compare clean
        piles: [P(0, 'run', [E(5, 'h'), E(6, 'h'), mid, E(8, 'h'), E(9, 'h')])],
      }));
      const pileEl = document.querySelector('#board .pile');
      const cards = [...pileEl.querySelectorAll('.card')];
      const bw = document.querySelector('#boardwrap');
      const out = {
        boardTop: bw.getBoundingClientRect().top, boardH: bw.getBoundingClientRect().height,
        pileW: pileEl.getBoundingClientRect().width, pileH: pileEl.getBoundingClientRect().height,
      };
      const jc = cards[2];
      if (jc) {
        const jr = jc.getBoundingClientRect();
        out.jokerRect = { left: jr.left, right: jr.right, top: jr.top, bottom: jr.bottom };
        out.nextTop = cards[3].getBoundingClientRect().top;
        const tag = jc.querySelector('.movetag');
        if (tag) {
          const tr = tag.getBoundingClientRect();
          out.tagRect = { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom };
          out.tagText = tag.textContent;
          const hit = document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2);
          out.tagHit = hit === tag;
        }
      }
      return out;
    }, withJoker);
    const withB = await stageCol(true);
    check('column: the mid-column joker (not the last card) carries the "1/3" badge',
      withB.tagText === '1/3', JSON.stringify(withB));
    check('column: the next card really overlaps the joker card box from below (cover exists)',
      withB.nextTop > withB.jokerRect.top && withB.nextTop < withB.jokerRect.bottom,
      'nextTop=' + withB.nextTop + ' joker ' + withB.jokerRect.top + '..' + withB.jokerRect.bottom);
    check('column: badge box sits INSIDE its card\'s exposed top strip (top-right)',
      !!withB.tagRect && withB.tagRect.left >= withB.jokerRect.left - 0.5 && withB.tagRect.right <= withB.jokerRect.right + 0.5 &&
      withB.tagRect.top >= withB.jokerRect.top - 0.5 && withB.tagRect.bottom <= withB.nextTop + 0.5,
      JSON.stringify(withB.tagRect) + ' vs card ' + JSON.stringify(withB.jokerRect) + ' strip ends ' + withB.nextTop);
    check('column: badge is the topmost element at its center — visible in the exposed strip',
      withB.tagHit === true);
    const noB = await stageCol(false);
    check('column: pile geometry identical with and without the badge',
      Math.abs(withB.pileW - noB.pileW) <= 1 && Math.abs(withB.pileH - noB.pileH) <= 1,
      'pile ' + withB.pileW + 'x' + withB.pileH + ' vs ' + noB.pileW + 'x' + noB.pileH);
    check('column: board top/height identical with and without the badge (grow-only sizing untouched)',
      Math.abs(withB.boardTop - noB.boardTop) <= 1 && Math.abs(withB.boardH - noB.boardH) <= 1,
      'board ' + withB.boardTop + '/' + withB.boardH + ' vs ' + noB.boardTop + '/' + noB.boardH);

    await page.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
