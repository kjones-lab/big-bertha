#!/usr/bin/env node
/* Reproduction + regression suite for the "missing DISCARD button /
   clipped selected card" report (live play, 2026-12-09):
   Round 3, viewer NOT DOWN, 13 cards (two-row hand), J of hearts
   selected, no DISCARD button anywhere, and the selected card's top
   sliver + check badge sliced off at the top of the hand.

   What this suite stages and measures (Playwright, 390x844, real
   client renderGame):
   SYMPTOM 1 — the DISCARD button:
     A) the screenshot state in the DRAW stage: actions row empty BY
        DESIGN (drawing is tap-the-pile since v21) and both piles
        carry the drawtap glow — the glow exists only in the draw
        stage, which is how the screenshot state is identified.
     B) the same state in the ACT stage (13 and 14 cards): DISCARD is
        rendered, visible, and tappable (elementFromPoint at its
        center returns the button — not covered by hand/sortbar).
     C) the full flow: card selected during the draw stage -> real
        tap on the deck -> draw act sent -> server-style state push
        (stage 'act', drawn card added, selection NOT touched, exactly
        like the real client) -> DISCARD present, the pre-draw
        selection still selected, tapping DISCARD sends the discard
        act for that card. Same flow via the discard-pile tap.
     D) selection made AFTER the draw (act stage, tap a card with the
        mouse): DISCARD present before and after selecting, and the
        discard goes through.
   SYMPTOM 2 — the clipped selected card:
     E) two-row hand, top-row card selected: the check badge's box
        must lie fully inside #hand's clip box (badge.top >=
        hand.top), elementFromPoint at the badge's top-center inset
        returns the card or the hand itself (the badge is
        pointer-events:none by design — a FOREIGN element there, like
        the sort button, means the badge is clipped away and the sort
        bar shows through), and elementFromPoint at the card's
        top-center and the badge's center returns the card.
     F) one-row hand, same assertions.
     G) geometry invariance: with vs without a selection, the rects of
        #hand, #sortbar, #actions and every UNSELECTED card are
        identical — the fix must not shift anything.
   Run: node scripts/geometry-discardbtn.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('/home/hatch/workspace/dev-tools/node_modules/playwright');

const PUB = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(PUB, p);
  if (!f.startsWith(PUB) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
const close = (a, b, tol) => Math.abs(a - b) <= (tol == null ? 1 : tol);

const FIXTURE = `
  const C = (id, rank, suit) => ({ id, rank, suit, joker: false });
  const seat = (name, count, down, isBot, over) => Object.assign({ name, rank: isBot ? null : 0, count, down, connected: true, isBot, tag: null, total: 0, roundScores: [], substituted: false, booted: false, ready: false }, over || {});
  const E = (rank, suit, over) => Object.assign({ rank, suit, joker: false, locked: false, moves: 0 }, over || {});
  const run = (owner, suit, entries) => ({ owner, type: 'run', entries });
  // the screenshot hand: top row 2h 6h 8h Jh 8c 4d 5d, bottom 6d Td Kd 6s 8s 9s (Jh = id 4)
  const HAND13 = [C(1,2,'h'), C(2,6,'h'), C(3,8,'h'), C(4,11,'h'), C(5,8,'c'), C(6,4,'d'), C(7,5,'d'),
                  C(8,6,'d'), C(9,10,'d'), C(10,13,'d'), C(11,6,'s'), C(12,8,'s'), C(13,9,'s')];
  const HAND14 = HAND13.concat([C(14,3,'s')]);
  const QC = C(900, 12, 'c');
  const PILES = [
    run(2, 'h', [E(10,'h'), E(11,'h',{joker:true}), E(12,'h'), E(13,'h')]),
    run(2, 'h', [E(1,'h'), E(2,'h',{joker:true}), E(3,'h'), E(4,'h'), E(5,'h')]),
    run(3, 'd', [E(11,'d'), E(12,'d'), E(13,'d',{joker:true}), E(1,'d')]),
    run(3, 'c', [E(1,'c'), E(2,'c',{joker:true}), E(3,'c'), E(4,'c')]),
  ];
  function shotGame(over) {
    return Object.assign({
      round: 3, maxRound: 7, contract: '2 runs of 4', phase: 'turn', turn: 0, stage: 'draw',
      playsLeft: 0, laidThisTurn: false, mustDeck: false, flipAvailable: null, dealer: 0,
      deckCount: 42, discardTop: QC, discardLive: true, flipCard: null,
      lastDiscard: QC, lastDiscardKind: 'discard', lastDiscardTaker: null, window: null,
      seats: [seat('Kyle', 13, false, false), seat('Tammy Two-Shoes', 11, false, true), seat('Betsy Bear', 3, true, true), seat('Toothless Darryl', 4, true, true)],
      piles: PILES, myHand: HAND13.slice(),
    }, over || {});
  }
  window.__S = {
    shotDraw: () => shotGame({}),
    shotAct13: () => shotGame({ stage: 'act' }),
    shotAct14: () => shotGame({ stage: 'act', myHand: HAND14.slice() }),
    bareDraw13: () => shotGame({ piles: [] }),
    bareAct11: () => { const g = shotGame({ stage: 'act', piles: [] }); g.myHand = HAND13.slice(0, 11); g.seats[0] = seat('Kyle', 11, false, false); return g; },
    bareDraw11: () => { const g = shotGame({ piles: [] }); g.myHand = HAND13.slice(0, 11); g.seats[0] = seat('Kyle', 11, false, false); return g; },
  };
  // full state replacement INCLUDING the selection (a fresh stage)
  window.__setState = (game, selIds) => { view = { mode: 'single', you: 0, game }; selected = new Set(selIds || []); selOrder = [...selected]; show('scr-game'); renderGame(); };
  // a server state push mid-game: the real client keeps its selection
  // (renderHand only prunes ids that left the hand) — mirror that here
  window.__pushState = game => { view.game = game; renderGame(); };
  window.__wrapSend = () => {
    window.__sent = [];
    const orig = window.send;
    window.send = o => { window.__sent.push(o); orig(o); };
  };
  window.__acts = a => (window.__sent || []).filter(o => o.t === 'act' && o.a === a);
  window.__probe = () => {
    const btns = [...document.querySelectorAll('#actions button')];
    const dis = btns.find(b => b.textContent.trim() === 'DISCARD');
    let disInfo = null;
    if (dis) {
      const b = dis.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      disInfo = { w: b.width, h: b.height, hitIsBtn: hit === dis, hitTag: hit ? (hit.id || hit.className || hit.tagName) : 'none' };
    }
    return {
      btnTexts: btns.map(b => b.textContent.trim()),
      discard: disInfo,
      deckGlow: document.getElementById('deckcol').classList.contains('drawtap'),
      discGlow: document.getElementById('discardcol').classList.contains('drawtap'),
      status: document.getElementById('status').textContent,
      selIds: [...document.querySelectorAll('#hand .card.sel')].map(el => +el.dataset.cid),
    };
  };
  window.__clip = cid => {
    const hand = document.getElementById('hand');
    const card = document.querySelector('#hand .card[data-cid="' + cid + '"]');
    if (!card) return null;
    const hr = hand.getBoundingClientRect(), cr = card.getBoundingClientRect();
    const badge = card.querySelector('.selbadge');
    const br = badge ? badge.getBoundingClientRect() : null;
    const hitAt = (x, y) => {
      let el = document.elementFromPoint(x, y);
      if (!el) return 'none';
      // elementFromPoint returns the deepest painted element: a card's
      // own children (.tl/.pip) ARE the card for our purposes — walk up
      // to the card element before reporting
      let n = el;
      while (n && !(n.dataset && n.dataset.cid)) n = n.parentElement;
      if (n) return 'card:' + n.dataset.cid;
      return el.id || el.className || el.tagName;
    };
    return {
      handTop: hr.top, handBottom: hr.bottom,
      cardTop: cr.top, cardBottom: cr.bottom,
      badgeTop: br ? br.top : null, badgeBottom: br ? br.bottom : null,
      // task-prescribed probes: card top-center, badge center
      hitCardTopCenter: hitAt(cr.left + cr.width / 2, cr.top + 1),
      hitBadgeCenter: br ? hitAt(br.left + br.width / 2, br.top + br.height / 2) : null,
      // strict paint probe: 1px inside the badge's own top edge — if the
      // badge is clipped away there, the hit lands on a foreign element
      hitBadgeTop: br ? hitAt(br.left + br.width / 2, br.top + 1) : null,
    };
  };
  window.__rects = () => {
    const r = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { t: +b.top.toFixed(1), b: +b.bottom.toFixed(1), l: +b.left.toFixed(1), r: +b.right.toFixed(1) }; };
    const out = { hand: r(document.getElementById('hand')), sortbar: r(document.getElementById('sortbar')), actions: r(document.getElementById('actions')), cards: {} };
    document.querySelectorAll('#hand .card').forEach(el => { out.cards[el.dataset.cid] = r(el); });
    return out;
  };`;

(async () => {
  await new Promise(res => server.listen(8991, '127.0.0.1', res));
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', e => console.log('  (page error, informational: ' + e.message + ')'));
  await page.goto('http://127.0.0.1:8991/', { waitUntil: 'load' });
  await page.waitForTimeout(600);
  await page.addStyleTag({ content: '#scr-game{padding-top:121px !important; padding-bottom:44px !important;}' });
  await page.evaluate(FIXTURE);
  await page.evaluate(() => window.__wrapSend());
  const set = async (name, sel) => { await page.evaluate(([n, s]) => { window.__sent = []; window.__setState(window.__S[n](), s); }, [name, sel || []]); await page.waitForTimeout(120); };
  const probe = () => page.evaluate(() => window.__probe());

  /* ---------- A) the screenshot state, DRAW stage ---------- */
  await set('shotDraw', [4]);
  let p = await probe();
  console.log('  A) draw stage: buttons=' + JSON.stringify(p.btnTexts) + ' deckGlow=' + p.deckGlow + ' discGlow=' + p.discGlow + ' sel=' + JSON.stringify(p.selIds) + ' status="' + p.status + '"');
  check('A: screenshot state (draw stage) renders NO action buttons — DISCARD is correctly absent before the draw',
    !p.btnTexts.includes('DISCARD') && !p.btnTexts.includes('LAY DOWN'), JSON.stringify(p.btnTexts));
  check('A: both piles carry the drawtap glow (the glow exists ONLY in the draw stage — this is what identifies the screenshot state)',
    p.deckGlow && p.discGlow);
  check('A: the J of hearts (id 4) is selected', p.selIds.length === 1 && p.selIds[0] === 4, JSON.stringify(p.selIds));

  /* ---------- B) the same state, ACT stage ---------- */
  for (const [name, label] of [['shotAct13', 'act stage, 13 cards'], ['shotAct14', 'act stage, 14 cards (drew this turn)']]) {
    await set(name, [4]);
    p = await probe();
    console.log('  B) ' + label + ': buttons=' + JSON.stringify(p.btnTexts) + ' discard=' + JSON.stringify(p.discard));
    check('B: ' + label + ': DISCARD is rendered', !!p.discard);
    check('B: ' + label + ': DISCARD is tappable (elementFromPoint at its center returns the button, not the hand/sortbar)',
      !!p.discard && p.discard.hitIsBtn, p.discard ? 'hit=' + p.discard.hitTag : 'no button');
    check('B: ' + label + ': no drawtap glow in the act stage', !p.deckGlow && !p.discGlow);
  }

  /* ---------- C) the full flow: select in draw stage -> tap deck -> act push -> DISCARD ---------- */
  await set('shotDraw', [4]);
  await page.click('#deckslot .card');
  await page.waitForTimeout(80);
  let draws = await page.evaluate(() => window.__acts('draw'));
  check('C: tapping the deck sends the deck-draw act', draws.length === 1 && draws[0].source === 'deck', JSON.stringify(draws));
  await page.evaluate(() => { window.__sent = []; window.__pushState(window.__S.shotAct14()); });
  await page.waitForTimeout(120);
  p = await probe();
  console.log('  C) after draw push: buttons=' + JSON.stringify(p.btnTexts) + ' sel=' + JSON.stringify(p.selIds));
  check('C: after the draw resolves, DISCARD appears', !!p.discard && p.discard.hitIsBtn);
  check('C: the pre-draw selection survives the draw (J of hearts still selected)', p.selIds.length === 1 && p.selIds[0] === 4, JSON.stringify(p.selIds));
  const disBtn = page.locator('#actions button', { hasText: 'DISCARD' });
  await disBtn.click();
  await page.waitForTimeout(80);
  let discs = await page.evaluate(() => window.__acts('discard'));
  check('C: tapping DISCARD sends the discard act for the selected card (id 4)',
    discs.length === 1 && discs[0].cardId === 4, JSON.stringify(discs));

  /* ---------- C2) same flow via the discard-pile tap ---------- */
  await set('shotDraw', [4]);
  await page.click('#discardslot .card');
  await page.waitForTimeout(80);
  draws = await page.evaluate(() => window.__acts('draw'));
  check('C2: tapping the discard pile sends the pile-draw act', draws.length === 1 && draws[0].source === 'discard', JSON.stringify(draws));
  await page.evaluate(() => { window.__sent = []; window.__pushState(window.__S.shotAct14()); });
  await page.waitForTimeout(120);
  p = await probe();
  check('C2: after a pile-tap draw, DISCARD appears with the selection intact',
    !!p.discard && p.discard.hitIsBtn && p.selIds.length === 1 && p.selIds[0] === 4, JSON.stringify(p.selIds));

  /* ---------- D) selection made AFTER the draw ---------- */
  await set('shotAct13', []);
  p = await probe();
  check('D: act stage with NO selection still renders DISCARD (selection is not a precondition)', !!p.discard);
  const card4 = await page.locator('#hand .card[data-cid="4"]').boundingBox();
  await page.mouse.click(card4.x + card4.width / 2, card4.y + card4.height / 2);
  await page.waitForTimeout(120);
  p = await probe();
  console.log('  D) after mouse tap on card 4: sel=' + JSON.stringify(p.selIds) + ' buttons=' + JSON.stringify(p.btnTexts));
  check('D: tapping a card in the act stage selects it', p.selIds.length === 1 && p.selIds[0] === 4, JSON.stringify(p.selIds));
  check('D: DISCARD still present and tappable after selecting', !!p.discard && p.discard.hitIsBtn);

  /* ---------- E) symptom 2: two-row hand, top-row selection ---------- */
  await set('bareDraw13', [4]);
  let cl = await page.evaluate(() => window.__clip(4));
  console.log('  E) two-row: handTop=' + cl.handTop.toFixed(1) + ' cardTop=' + cl.cardTop.toFixed(1) + ' badgeTop=' + cl.badgeTop.toFixed(1) + ' badgeBottom=' + cl.badgeBottom.toFixed(1) + ' hitCardTop=' + cl.hitCardTopCenter + ' hitBadgeCenter=' + cl.hitBadgeCenter + ' hitBadgeTop=' + cl.hitBadgeTop);
  check('E: two-row: the check badge box lies FULLY inside the hand clip box (badge.top >= hand.top)',
    cl.badgeTop >= cl.handTop - 0.5, 'badge top is ' + (cl.handTop - cl.badgeTop).toFixed(1) + 'px above the hand top');
  check('E: two-row: the selected card top is not above the hand clip box (card.top >= hand.top)',
    cl.cardTop >= cl.handTop - 0.5, 'cardTop-handTop=' + (cl.cardTop - cl.handTop).toFixed(1));
  check('E: two-row: elementFromPoint at the card top-center returns the selected card', cl.hitCardTopCenter === 'card:4', cl.hitCardTopCenter);
  check('E: two-row: elementFromPoint at the badge center returns the selected card (badge is pointer-events:none; the card is its hit target)',
    cl.hitBadgeCenter === 'card:4', cl.hitBadgeCenter);
  // at the badge's top-center the badge hangs over the hand's own
  // background (not over the card), so a healthy hit is the card or
  // #hand itself — a FOREIGN element (sort button, sortbar) there
  // means the badge is clipped away and the sort bar shows through
  check('E: two-row: elementFromPoint 1px inside the badge top edge returns the card or the hand itself (badge not clipped away)',
    cl.hitBadgeTop === 'card:4' || cl.hitBadgeTop === 'hand', cl.hitBadgeTop);

  /* ---------- F) symptom 2: one-row hand ---------- */
  await set('bareDraw11', [4]);
  cl = await page.evaluate(() => window.__clip(4));
  console.log('  F) one-row: handTop=' + cl.handTop.toFixed(1) + ' cardTop=' + cl.cardTop.toFixed(1) + ' badgeTop=' + cl.badgeTop.toFixed(1) + ' hitCardTop=' + cl.hitCardTopCenter + ' hitBadgeCenter=' + cl.hitBadgeCenter + ' hitBadgeTop=' + cl.hitBadgeTop);
  check('F: one-row: the check badge box lies FULLY inside the hand clip box', cl.badgeTop >= cl.handTop - 0.5,
    'badge top is ' + (cl.handTop - cl.badgeTop).toFixed(1) + 'px above the hand top');
  check('F: one-row: elementFromPoint at the card top-center returns the selected card', cl.hitCardTopCenter === 'card:4', cl.hitCardTopCenter);
  check('F: one-row: elementFromPoint at the badge center returns the selected card', cl.hitBadgeCenter === 'card:4', cl.hitBadgeCenter);
  check('F: one-row: elementFromPoint 1px inside the badge top edge returns the card or the hand itself', cl.hitBadgeTop === 'card:4' || cl.hitBadgeTop === 'hand', cl.hitBadgeTop);

  /* ---------- G) geometry invariance: selection shifts nothing else ---------- */
  await set('bareDraw13', []);
  const r0 = await page.evaluate(() => window.__rects());
  await set('bareDraw13', [4]);
  const r1 = await page.evaluate(() => window.__rects());
  const sameRect = (a, b) => a && b && close(a.t, b.t) && close(a.b, b.b) && close(a.l, b.l) && close(a.r, b.r);
  check('G: #hand rect identical with and without a selection', sameRect(r0.hand, r1.hand), JSON.stringify(r1.hand));
  check('G: #sortbar and #actions rects identical with and without a selection',
    sameRect(r0.sortbar, r1.sortbar) && sameRect(r0.actions, r1.actions));
  const othersSame = Object.keys(r0.cards).every(id => id === '4' || sameRect(r0.cards[id], r1.cards[id]));
  check('G: every UNSELECTED card rect identical with and without a selection', othersSame);

  await browser.close();
  server.close();
  console.log(failures ? '\n' + failures + ' FAILURE(S)' : '\nALL CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('SUITE ERROR', e); process.exit(1); });
