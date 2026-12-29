'use strict';
/* Big Bertha — server-authoritative 4-player card game.
   Single file server: HTTP static + PWA, WebSocket realtime, JSON store on DATA_DIR. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });
const STORE_FILE = path.join(DATA_DIR, 'store.json');

/* ---------------- Store: accounts / records / rank ---------------- */
let store = { accounts: {}, tokens: {}, transferCodes: {} };
try {
  const raw = fs.readFileSync(STORE_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.accounts || typeof parsed.accounts !== 'object') {
    throw new Error('store.json does not have the expected shape');
  }
  store = parsed;
} catch (e) {
  if (e.code !== 'ENOENT') {
    // B3: a store that exists but cannot be loaded is NEVER silently
    // discarded. Quarantine it under a timestamped name (the original
    // bytes stay recoverable on disk), shout about it in the log, and
    // only then start fresh.
    const quarantine = STORE_FILE + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-');
    let quarantined = false;
    try { fs.renameSync(STORE_FILE, quarantine); quarantined = true; } catch (e2) { console.error('store quarantine failed', e2.message); }
    console.error('*** CORRUPT STORE: ' + STORE_FILE + ' could not be loaded (' + e.message + '). ' +
      (quarantined ? 'The unreadable file was quarantined to ' + quarantine + ' and is preserved on disk for recovery. ' : 'The unreadable file could NOT be moved aside; it will be overwritten by the next save. ') +
      'Starting from a FRESH store — all previously stored accounts/records/saves are NOT loaded. ***');
  }
  /* ENOENT: first boot, a fresh store is normal */
}
if (!store.saves) store.saves = {}; // username -> serialized single-player game (SAVE & LEAVE)
let saveTimer = null;
function saveStore() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      // B3: atomic write — serialize to a temp file in the SAME
      // directory, fsync it, then rename over store.json. A crash at
      // any point leaves either the old store or the new one intact,
      // never a half-written file.
      const tmp = STORE_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(store));
      const fd = fs.openSync(tmp, 'r');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, STORE_FILE);
    } catch (e) { console.error('store save failed', e.message); }
  }, 250);
}
const USERNAME_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/* Bot-learning persistence (2026-12-25): the LEARN state itself is
   declared with the Bot AI below; these two only move it to disk.
   loadLearn is CALLED at the bottom of the file, once LEARN exists. */
const LEARN_FILE = path.join(DATA_DIR, 'learning.json');
function loadLearn() {
  try {
    const d = JSON.parse(fs.readFileSync(LEARN_FILE, 'utf8'));
    if (d && d.v === 1 && d.win && d.totals) LEARN = Object.assign(defaultLearn(), d);
  } catch (e) { /* no file yet, or unreadable: start fresh */ }
}
function saveLearn() {
  try {
    const tmp = LEARN_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(LEARN));
    fs.renameSync(tmp, LEARN_FILE);
  } catch (e) { console.error('learn save failed', e.message); }
}
function genUsername() {
  let u;
  do { u = ''; for (let i = 0; i < 8; i++) u += USERNAME_CHARS[crypto.randomInt(USERNAME_CHARS.length)]; }
  while (store.accounts[u]);
  return u;
}
function newStats() {
  return { games: 0, first: 0, second: 0, third: 0, fourth: 0, lifetimePoints: 0, lowestGame: null, highestGame: null, highestRound: null, jokersUsed: 0 };
}
function createAccount(screenName) {
  const username = genUsername();
  const token = crypto.randomBytes(24).toString('hex');
  const acct = { username, token, screenName: screenName || 'Player', rank: 0, createdAt: Date.now(), stats: { single: newStats(), multi: newStats() }, monthly: newStats(), monthKey: currentMonthKey() };
  store.accounts[username] = acct;
  store.tokens[token] = username;
  saveStore();
  return acct;
}
function accountByToken(token) {
  if (!token) return null;
  const u = store.tokens[token];
  return u ? store.accounts[u] : null;
}
function publicStats(acct) { return { username: acct.username, screenName: acct.screenName, rank: acct.rank, stats: acct.stats, isAdmin: isAdmin(acct) }; }

/* Admin gate: an account is admin iff its generated username exactly matches
   the ADMIN_USERNAME env var. Until that var is set, NO account is admin and
   the admin features are dormant. */
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || '';
function isAdmin(acct) { return !!ADMIN_USERNAME && !!acct && acct.username === ADMIN_USERNAME; }

/* Leaderboard: the top 10 accounts that have at least one recorded
   (completed 7-round) game, combined across the single + multiplayer
   records — the same combined basis as the rank score itself. Ordering
   is the user's chain: rank desc, then most 1st-place finishes, then
   most 2nd-place finishes, then LEAST lifetime points (points are
   bad), then most games played, then earliest registration — so the
   order is always stable and reproducible. Only the four display
   fields ever leave the server. */
function leaderboardSorted() {
  const mk = currentMonthKey();
  return Object.values(store.accounts)
    .map(a => { const m = ensureMonthly(a, mk); return {
      username: a.username, screenName: a.screenName, rank: a.rank, createdAt: a.createdAt || 0,
      games: m.games, first: m.first, second: m.second, points: m.lifetimePoints,
    }; })
    .filter(r => r.games > 0)
    .sort((x, y) => (y.rank - x.rank) || (y.first - x.first) || (y.second - x.second) ||
      (x.points - y.points) || (y.games - x.games) || (x.createdAt - y.createdAt));
}
function leaderboardRows() {
  return leaderboardSorted().slice(0, 10)
    .map((r, i) => ({ pos: i + 1, screenName: r.screenName, username: r.username, rank: r.rank }));
}
/* Admin leaderboard: the SAME ordering with no top-10 cap, plus the
   tie-break inputs (1sts, 2nds, lifetime points, games) so the admin
   can audit why the board is ordered the way it is. Admin-only — the
   request is gated exactly like the ACTIVE USERS list. */
function adminLeaderboardRows() {
  return leaderboardSorted()
    .map((r, i) => ({ pos: i + 1, screenName: r.screenName, username: r.username, rank: r.rank, first: r.first, second: r.second, points: r.points, games: r.games }));
}

/* ---------------- Cards & rules engine ---------------- */
const SUITS = ['s', 'h', 'd', 'c']; // spades hearts diamonds clubs
let cardSeq = 1;
function buildDeck() {
  const cards = [];
  for (let d = 0; d < 2; d++)
    for (const s of SUITS)
      for (let r = 1; r <= 13; r++) cards.push({ id: cardSeq++, rank: r, suit: s, joker: false });
  for (let j = 0; j < 4; j++) cards.push({ id: cardSeq++, rank: 0, suit: 'j', joker: true });
  return shuffle(cards);
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function cardPoints(c) { if (c.joker) return 50; if (c.rank === 1) return 20; if (c.rank >= 11) return 10; return c.rank; }
function handPoints(hand) { return hand.reduce((t, c) => t + cardPoints(c), 0); }
const CONTRACTS = [
  [{ t: 'set' }, { t: 'set' }],
  [{ t: 'set' }, { t: 'run' }],
  [{ t: 'run' }, { t: 'run' }],
  [{ t: 'set' }, { t: 'set' }, { t: 'set' }],
  [{ t: 'set' }, { t: 'set' }, { t: 'run' }],
  [{ t: 'set' }, { t: 'run' }, { t: 'run' }],
  [{ t: 'run' }, { t: 'run' }, { t: 'run' }],
];
const CONTRACT_LABEL = ['2 sets of 3', 'a set of 3 + a run of 4', '2 runs of 4', '3 sets of 3', '2 sets of 3 + a run of 4', 'a set of 3 + 2 runs of 4', '3 runs of 4'];
function groupSize(spec) { return spec.t === 'set' ? 3 : 4; }

/* A group is an array of cards. For runs we also compute slot assignment:
   returns array of {id, as} (as = represented rank 1..14, 14 = high ace) or null. */
function setAssignment(cards) {
  if (cards.length !== 3) return null;
  const nats = cards.filter(c => !c.joker);
  if (!nats.length) return null;
  const rank = nats[0].rank;
  if (!nats.every(c => c.rank === rank)) return null;
  return cards.map(c => ({ id: c.id, as: rank }));
}
function runAssignment(cards) {
  if (cards.length !== 4) return null;
  const nats = cards.filter(c => !c.joker);
  if (!nats.length) return null;
  const suit = nats[0].suit;
  if (!nats.every(c => c.suit === suit)) return null;
  // try every window lo..lo+3 within 1..14; naturals map rank->as (ace: 1 or 14)
  const options = nats.map(c => (c.rank === 1 ? [1, 14] : [c.rank]));
  for (let lo = 1; lo <= 11; lo++) {
    const hi = lo + 3;
    // assign naturals greedily: each natural must fit a distinct slot in window
    const used = new Set();
    const placed = new Map();
    let ok = true;
    for (let i = 0; i < nats.length; i++) {
      const fit = options[i].filter(v => v >= lo && v <= hi && !used.has(v));
      if (!fit.length) { ok = false; break; }
      used.add(fit[0]); placed.set(nats[i].id, fit[0]);
    }
    if (!ok) continue;
    // verify a full assignment exists via simple backtrack (small n)
    if (!assignBacktrack(nats, options, lo, hi)) continue;
    const finalMap = assignBacktrack(nats, options, lo, hi);
    const jokers = cards.filter(c => c.joker);
    const freeSlots = [];
    for (let v = lo; v <= hi; v++) if (![...finalMap.values()].includes(v)) freeSlots.push(v);
    const out = [];
    for (const c of cards) {
      if (c.joker) out.push({ id: c.id, as: freeSlots.shift() });
      else out.push({ id: c.id, as: finalMap.get(c.id) });
    }
    out.sort((a, b) => a.as - b.as);
    return out;
  }
  return null;
}
function assignBacktrack(nats, options, lo, hi) {
  const used = new Set(); const map = new Map();
  function bt(i) {
    if (i === nats.length) return true;
    for (const v of options[i]) {
      if (v < lo || v > hi || used.has(v)) continue;
      used.add(v); map.set(nats[i].id, v);
      if (bt(i + 1)) return true;
      used.delete(v); map.delete(nats[i].id);
    }
    return false;
  }
  return bt(0) ? map : null;
}
function groupAssignment(cards, type) { return type === 'set' ? setAssignment(cards) : runAssignment(cards); }

/* Validate a client-chosen assignment ([{id, as}]) for a group. The human
   player picks the arrangement, so a run joker may legitimately represent a
   different slot than the default (lowest-window) assignment. Returns the
   normalized assignment or null if it is not a legal one for these cards. */
function validateAssign(cards, type, assign) {
  if (!Array.isArray(assign) || assign.length !== cards.length) return null;
  const nats = cards.filter(c => !c.joker);
  if (!nats.length) return null;
  const byId = new Map(cards.map(c => [c.id, c]));
  const seenIds = new Set();
  const out = [];
  for (const a of assign) {
    if (!a || !byId.has(a.id) || seenIds.has(a.id) || !Number.isInteger(a.as)) return null;
    seenIds.add(a.id);
    out.push({ id: a.id, as: a.as });
  }
  if (type === 'set') {
    const rank = nats[0].rank;
    if (!nats.every(c => c.rank === rank)) return null;
    if (!out.every(a => a.as === rank)) return null;
    return out;
  }
  // run: naturals one suit; slots distinct, contiguous lo..lo+3 within 1..14;
  // every natural must sit on its own rank (ace may sit at 1 or 14)
  const suit = nats[0].suit;
  if (!nats.every(c => c.suit === suit)) return null;
  const vals = out.map(a => a.as);
  if (new Set(vals).size !== vals.length) return null;
  const lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo !== 3 || lo < 1 || hi > 14) return null;
  for (const a of out) {
    const c = byId.get(a.id);
    if (c.joker) continue;
    if (!(a.as === c.rank || (c.rank === 1 && a.as === 14))) return null;
  }
  out.sort((x, y) => x.as - y.as);
  return out;
}

/* Find all ways to satisfy the contract from a hand (for AI + tutorial hints).
   Returns list of groupings; each grouping = [{type, cards:[card], assign:[{id,as}]}]. */
function findGroupings(hand, contract) {
  const results = [];
  const byId = new Map(hand.map(c => [c.id, c]));
  function combos(arr, k, start, cur, out) {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = start; i < arr.length; i++) { cur.push(arr[i]); combos(arr, k, i + 1, cur, out); cur.pop(); }
  }
  // candidate pools are pre-filtered by rank (sets) or suit (runs) so a fat
  // hand cannot explode the search combinatorially
  function candidatesFor(spec, avail) {
    const jokers = avail.filter(c => c.joker);
    const pools = [];
    if (spec.t === 'set') {
      const ranks = [...new Set(avail.filter(c => !c.joker).map(c => c.rank))];
      for (const r of ranks) pools.push([...avail.filter(c => !c.joker && c.rank === r), ...jokers]);
    } else {
      for (const s of SUITS) pools.push([...avail.filter(c => !c.joker && c.suit === s), ...jokers]);
    }
    const out = [];
    for (const pool of pools) combos(pool, groupSize(spec), 0, [], out);
    return out;
  }
  function search(specIdx, usedIds, groups) {
    if (results.length >= 24) return;
    if (specIdx === contract.length) { results.push(groups.slice()); return; }
    const spec = contract[specIdx];
    const avail = hand.filter(c => !usedIds.has(c.id));
    const cand = candidatesFor(spec, avail);
    for (const g of cand) {
      const assign = groupAssignment(g, spec.t);
      if (!assign) continue;
      g.forEach(c => usedIds.add(c.id));
      groups.push({ type: spec.t, cards: g, assign });
      search(specIdx + 1, usedIds, groups);
      groups.pop();
      g.forEach(c => usedIds.delete(c.id));
    }
  }
  // order specs so runs/sets both get tried; contract order is fine
  search(0, new Set(), []);
  // dedupe identical groupings (same groups regardless of order)
  const seen = new Set(); const uniq = [];
  for (const g of results) {
    const key = g.map(gr => gr.assign.map(a => a.id + ':' + a.as).sort().join(',')).sort().join('|');
    if (!seen.has(key)) { seen.add(key); uniq.push(g); }
  }
  return uniq;
}
function validateGrouping(hand, contract, groups) {
  // groups: [{type, cardIds:[..]}] in any order; must match contract multiset exactly
  if (!Array.isArray(groups) || groups.length !== contract.length) return null;
  const specCounts = { set: 0, run: 0 };
  contract.forEach(s => specCounts[s.t]++);
  const used = new Set();
  const out = [];
  for (const g of groups) {
    if (!g || (g.type !== 'set' && g.type !== 'run')) return null;
    if (specCounts[g.type] <= 0) return null;
    specCounts[g.type]--;
    if (!Array.isArray(g.cardIds) || g.cardIds.length !== (g.type === 'set' ? 3 : 4)) return null;
    const cards = [];
    for (const id of g.cardIds) {
      if (used.has(id)) return null;
      const c = hand.find(x => x.id === id);
      if (!c) return null;
      used.add(id); cards.push(c);
    }
    // a human may submit their chosen assignment (which joker is which card);
    // if present it must itself be legal — never silently fall back
    const assign = g.assign ? validateAssign(cards, g.type, g.assign) : groupAssignment(cards, g.type);
    if (!assign) return null;
    out.push({ type: g.type, cards, assign });
  }
  return out;
}

/* Pile plays: enumerate legal plays of one hand card onto a pile.
   Returns list of play descriptors:
   {kind:'set-add'} | {kind:'run-extend', as} | {kind:'run-replace', jokerId, jokerNewAsOptions}
   A submitted run-replace play carries jokerNewAs: the end slot the
   player chose for the freed joker (validated in applyPilePlay). */
function pilePlaysFor(card, pile) {
  const plays = [];
  if (pile.type === 'set') {
    if (card.joker || card.rank === pile.rank) plays.push({ kind: 'set-add' });
    return plays;
  }
  // run pile: entries sorted by as; each entry {id, as, moves, joker}
  const entries = pile.entries;
  const lo = entries[0].as, hi = entries[entries.length - 1].as;
  if (card.joker) {
    if (lo - 1 >= 1) plays.push({ kind: 'run-extend', as: lo - 1 });
    if (hi + 1 <= 14) plays.push({ kind: 'run-extend', as: hi + 1 });
    return plays;
  }
  if (card.suit !== pile.suit) return plays;
  const asOpts = card.rank === 1 ? [1, 14] : [card.rank];
  for (const as of asOpts) {
    if (as === lo - 1 || as === hi + 1) plays.push({ kind: 'run-extend', as });
    const jEntry = entries.find(e => e.joker && e.as === as);
    if (jEntry && jEntry.moves < 3) {
      // joker can be repositioned only to an end slot (after removal the run stays contiguous)
      const opts = [];
      if (lo - 1 >= 1) opts.push(lo - 1);
      if (hi + 1 <= 14) opts.push(hi + 1);
      if (opts.length) plays.push({ kind: 'run-replace', jokerId: jEntry.id, jokerNewAsOptions: opts });
    }
  }
  return plays;
}

/* ---------------- Rooms & game state ---------------- */
const BOT_NAMES = ['Toothless Darryl', 'Betsy Bear', 'Billy Bob', 'Han Slav', 'Peg-Leg Pete', 'Mama June Bug', 'Big Earl', 'Tammy Two-Shoes', 'Skeeter Ray', 'Dolly Llama', 'Uncle Rico', 'Pam the Hammer'];
const rooms = new Map(); // code -> room
const acctRoom = new Map(); // username -> room
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
function genCode() {
  let c;
  do { c = ''; for (let i = 0; i < 4; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]; } while (rooms.has(c));
  return c;
}
/* B2: the ONE live connection per account. When an account
   (re)authenticates on a new socket — a second device signing in, a
   transfer claim, a reconnect racing a not-yet-dead socket — the new
   connection claims the account and the previous connection is
   revoked on the spot: it is detached from its room, flagged
   superseded (handleMsg refuses everything it sends from then on),
   and told its session moved. Moving an account to a new device
   therefore actually cuts the old device off. (Placed after genCode
   on purpose: several test suites extract pilePlaysFor by scanning
   to the next top-level function, and this block must not become
   that boundary.) */
const acctConn = new Map(); // username -> conn (the live one)
function claimAccountConn(conn, acct) {
  const prev = acctConn.get(acct.username);
  if (prev && prev !== conn) {
    prev.superseded = true;
    prev.room = null;
    send(prev.ws, { t: 'notice', msg: 'Your session moved to another device — this device no longer controls the game.' });
  }
  conn.superseded = false;
  acctConn.set(acct.username, conn);
}
function pickBotNames(n, taken) {
  const pool = shuffle(BOT_NAMES.filter(x => !taken.includes(x)));
  return pool.slice(0, n);
}
function makeSeat(opts) {
  return {
    acct: opts.acct || null, name: opts.name, isBot: !!opts.isBot,
    ws: null, connected: !!opts.isBot, quit: false, dropped: false, rematch: false, disconnectedAt: 0,
    lastInteract: 0, idleTimer: null, bootTimer: null, substituted: false, booted: false, penaltyApplied: false,
    hand: [], down: false, ready: false, total: 0, roundScores: [], jokersUsed: 0, nextFlag: false,
  };
}
/* A seat is bot-driven when it is a real bot, when its human quit, or when
   a disconnected human's seat has been substituted (or booted) under the
   multiplayer inactivity system. Plain disconnection alone — and the
   whole pre-substitution grace — never hands the seat to a bot, and in a
   solo room a drop pauses the game instead of substituting. */
function seatBotControlled(seat) { return seat.isBot || seat.quit || !!seat.substituted || !!seat.booted; }
function makeRoom(code, isPublic, mode) {
  return { code, public: !!isPublic, mode: mode || 'multi', phase: 'lobby', seats: [], hostSeat: 0, game: null, chat: [], createdAt: Date.now(), reapTimer: null };
}
function boardPiles(game) {
  const piles = [];
  game.seats.forEach((s, i) => s.piles.forEach(p => piles.push({ ...p, owner: i })));
  return piles;
}
function clearGameTimers(game) { (game.timers || []).forEach(clearTimeout); game.timers = []; }
const SPEED = process.env.BERTHA_FAST ? 0.04 : 1; // test-only pacing accelerator
function later(game, ms, fn) { const t = setTimeout(() => { if (game.paused) return; try { fn(); } catch (e) { console.error('timer error', e); } }, ms * SPEED); game.timers.push(t); return t; }
const R = (a, b) => a + Math.random() * (b - a);

/* ---------------- Pause (solo) & inactivity (multiplayer) ----------------
   A room with exactly ONE human (single player, tutorial, or a one-human
   room) freezes solid when that human's socket drops: pauseGame sets
   game.paused and clears every pending game timer, so no bot turn, no
   window resolution, no flip or round timer can fire. The game stays
   frozen even after he reconnects, until he explicitly resumes
   ({t:'resume'}), and resumeGame re-kicks whichever phase was
   interrupted.

   In a room with 2+ humans there is no pause. Instead, INACTIVITY —
   no interaction, app open or not — drives substitution:
   * An interaction is any 'act', 'knock', 'mine', 'ready' or 'chat'
     message from the seat (see noteInteraction); each one stamps
     seat.lastInteract.
   * The idle clock (IDLE_MS) runs ONLY while the game is waiting on
     that player: during their own turn (armed at beginTurn for
     max(turn start, last interaction) + IDLE_MS, re-armed by every
     interaction during the turn, disarmed when the turn passes), and
     during 'arrange', where it runs for every human seat at once from
     phase start. It never runs during other players' turns, the flip,
     or a knock window — an absent player's window/flip decisions simply
     never come and those phases resolve by their own timeouts.
   * When the clock lapses, a bot SUBSTITUTES for the seat: it takes
     over the current turn (or marks the seat READY in arrange) and
     drives the seat from there; the seat's name gains a " (Bot)"
     suffix in views, and the boot clock (BOOT_MS) starts.
   * Reclaim: {t:'takeback'} — or ANY interaction from the player while
     substituted — hands the seat back: pending bot steps re-check
     seatBotControlled and stop, control stays at the game's current
     stage, timers clear, suffix gone, no penalty.
   * Boot: if BOOT_MS passes with no reclaim, the −2 drop penalty lands
     immediately (exactly once — penaltyApplied is what the end-of-game
     drop path checks, and the game records nothing for the player), the
     seat stays bot-controlled for the rest of the game, and the account
     can never reclaim it. A connected booted player is told and sent to
     the menu; a disconnected one gets the notice on next sign-in.
   * Disconnection by itself triggers nothing: a dropped player simply
     cannot interact, so the same clocks substitute and boot them when
     their turn (or an arrange) comes.
   The idle/boot timers are raw setTimeouts on purpose: real-time
   clocks, not game timers — not scaled by SPEED, not suspended by
   clearGameTimers / pause. Both durations are env-overridable. */
const IDLE_MS = Math.max(0, Number(process.env.BERTHA_IDLE_MS) || 30000);
const BOOT_MS = Math.max(0, Number(process.env.BERTHA_BOOT_MS) || 180000);
/* Flip-race and knock-window pacing (family test flight: the computer
   snatched the flip before humans could even register the card, and bot
   MINE!/knock reactions were too fast). After the flip card is revealed
   there is a reveal beat (FLIP_BEAT_MS) during which NO knock — human or
   bot — is accepted; bot flip-knocks then land a random
   BOT_FLIP_MIN..MAX_MS after the beat. In the knock window, bot MINE!
   lands BOT_MINE_MIN..MAX_MS after the window opens and bot knocks
   register BOT_KNOCK_MIN..MAX_MS after it (both clamped to land before
   the 5s window expires). Human timing is unchanged. All values are
   env-overridable for tests. */
const FLIP_BEAT_MS = Math.max(0, Number(process.env.BERTHA_FLIP_BEAT_MS) || 1200);
const BOT_FLIP_MIN_MS = Math.max(0, Number(process.env.BERTHA_BOT_FLIP_MIN_MS) || 2800);
const BOT_FLIP_MAX_MS = Math.max(BOT_FLIP_MIN_MS, Number(process.env.BERTHA_BOT_FLIP_MAX_MS) || 4500);
const BOT_MINE_MIN_MS = Math.max(0, Number(process.env.BERTHA_BOT_MINE_MIN_MS) || 2200);
const BOT_MINE_MAX_MS = Math.max(BOT_MINE_MIN_MS, Number(process.env.BERTHA_BOT_MINE_MAX_MS) || 3500);
const BOT_KNOCK_MIN_MS = Math.max(0, Number(process.env.BERTHA_BOT_KNOCK_MIN_MS) || 1800);
const BOT_KNOCK_MAX_MS = Math.max(BOT_KNOCK_MIN_MS, Number(process.env.BERTHA_BOT_KNOCK_MAX_MS) || 4200);
/* Lobby lifetime: a lobby seat survives its socket. A host who creates a
   room, copies the code, and switches to his texts to invite people must
   find his room — same code, same host seat — when he comes back. A
   lobby room is only reaped once EVERY human seat has been disconnected
   for this long (or when everyone explicitly leaves). */
const LOBBY_REAP_MS = Math.max(0, Number(process.env.BERTHA_LOBBY_REAP_MS) || 30 * 60 * 1000);
function roomHumanCount(room) { return room.seats.filter(s => s && !s.isBot && s.acct).length; }
function clearIdleTimer(seat) {
  if (seat && seat.idleTimer) { clearTimeout(seat.idleTimer); seat.idleTimer = null; }
}
function clearAwayTimers(seat) {
  if (!seat) return;
  clearIdleTimer(seat);
  if (seat.bootTimer) { clearTimeout(seat.bootTimer); seat.bootTimer = null; }
}
/* (Re)arm the idle clock for one seat if the game is currently waiting
   on them: their own turn, or the arrange phase (every human at once).
   Multiplayer rooms only — solo rooms pause instead of substituting. */
function armIdleTimer(room, idx) {
  const seat = room.seats[idx];
  if (!seat) return;
  clearIdleTimer(seat);
  if (seat.isBot || seat.quit || seat.booted || seat.substituted) return;
  if (roomHumanCount(room) < 2) return;
  const game = room.game;
  if (!game || game.ended || game.paused) return;
  let base;
  if (game.phase === 'turn' && game.turn === idx) base = Math.max(game.turnStartedAt || 0, seat.lastInteract || 0);
  else if (game.phase === 'arrange') base = Math.max(game.phaseStartedAt || 0, seat.lastInteract || 0);
  else return; // the clock never runs while the game is not waiting on this seat
  const delay = Math.max(0, base + IDLE_MS - Date.now());
  seat.idleTimer = setTimeout(() => {
    seat.idleTimer = null;
    const g2 = room.game;
    if (!g2 || g2.ended) return;
    const inContext = (g2.phase === 'turn' && g2.turn === idx) || g2.phase === 'arrange';
    if (!inContext) return;
    if ((seat.lastInteract || 0) + IDLE_MS > Date.now()) { armIdleTimer(room, idx); return; } // interacted since arming
    substituteSeat(room, idx);
  }, delay);
  if (seat.idleTimer.unref) seat.idleTimer.unref();
}
/* Every qualifying message from a seated player is an interaction: it
   stamps lastInteract, re-arms their idle clock while the game waits on
   them — and if a bot is currently substituting for them, the
   interaction itself reclaims the seat (before the message is
   dispatched, so the action lands as the player's own). */
const INTERACTION_TYPES = new Set(['act', 'knock', 'mine', 'ready', 'chat']);
function noteInteraction(room, idx, m) {
  if (!INTERACTION_TYPES.has(m.t)) return;
  const seat = room.seats[idx];
  if (!seat || seat.isBot) return;
  seat.lastInteract = Date.now();
  if (seat.substituted && !seat.booted) { reclaimSeat(room, idx); return; }
  const game = room.game;
  if (game && (game.phase === 'arrange' || (game.phase === 'turn' && game.turn === idx))) armIdleTimer(room, idx);
}
/* The idle clock lapsed: a bot substitutes for the seat
   (seatBotControlled covers it from here) and the boot clock starts.
   If the game is waiting on this seat the bot steps in right away —
   taking over the current turn, or marking the seat READY in arrange;
   window/flip phases resolve on their own timers and the bot acts when
   the following beginTurn sees the seat as bot-controlled. */
function substituteSeat(room, idx) {
  const seat = room.seats[idx];
  if (!seat || seat.isBot || seat.booted || seat.substituted) return;
  if (seat.quit) return;
  seat.substituted = true;
  clearIdleTimer(seat);
  seat.bootTimer = setTimeout(() => {
    seat.bootTimer = null;
    bootSeat(room, idx);
  }, BOOT_MS);
  if (seat.bootTimer.unref) seat.bootTimer.unref();
  const game = room.game;
  broadcastRoom(room);
  if (!game || game.ended || game.paused) return;
  if (game.phase === 'turn' && game.turn === idx) botTakeTurn(game, idx);
  else if (game.phase === 'arrange') { seat.ready = true; maybeFlip(game); }
}
/* Hand a substituted seat back to its player: the boot clock dies,
   pending bot steps stop (they re-check seatBotControlled), and if a
   bot was mid-turn on their behalf, control simply stays at the game's
   current stage — already drew means the human plays from 'act';
   already discarded means the turn has passed and they resume next
   turn. No penalty, suffix gone. booted is permanent and never reaches
   here (the rejoin paths and noteInteraction both gate it). */
function reclaimSeat(room, idx) {
  const seat = room.seats[idx];
  if (!seat || !seat.substituted || seat.booted) return;
  clearAwayTimers(seat);
  seat.substituted = false;
  seat.lastInteract = Date.now();
  broadcastRoom(room);
  armIdleTimer(room, idx); // if the game is waiting on them now, the clock restarts from the reclaim
}
/* The boot deadline lapsed with no reclaim: the −2 drop penalty is
   applied exactly once, right now (penaltyApplied is what the
   end-of-game drop path checks, so it can never land twice, and the
   game records nothing for this player), the seat stays bot-controlled
   for the rest of the game, and the account->room mapping is dropped so
   a later reconnect lands on the menu instead of reseating. A player
   who is connected (idle with the app open is the usual case) is told
   on the spot; a disconnected one is flagged for a notice at sign-in. */
function bootSeat(room, idx) {
  const seat = room.seats[idx];
  if (!seat || seat.isBot || seat.booted) return;
  if (seat.quit) return;
  seat.booted = true;
  seat.penaltyApplied = true;
  clearIdleTimer(seat);
  if (seat.acct) {
    applyQuitPenalty(seat.acct);
    if (acctRoom.get(seat.acct) === room) acctRoom.delete(seat.acct);
    if (seat.connected && seat.ws) {
      send(seat.ws, { t: 'booted', msg: 'Removed for inactivity — a bot has taken your seat for this game.' });
    } else {
      const acct = store.accounts[seat.acct];
      if (acct) { acct.bootNotice = true; saveStore(); }
    }
  }
  broadcastRoom(room);
}
function pauseGame(game) {
  if (!game || game.ended || game.paused) return;
  game.paused = true;
  game.pausedAt = Date.now(); // the abandoned-game reaper's clock starts here
  clearGameTimers(game);
}
function resumeGame(game) {
  if (!game || !game.paused) return; // idempotent: a no-op when not paused
  game.paused = false;
  game.pausedAt = 0;
  if (game.phase === 'arrange') {
    later(game, 600, () => maybeFlip(game));
  } else if (game.phase === 'flip') {
    kickFlip(game);
  } else if (game.phase === 'window') {
    kickWindow(game); // registered knocks are preserved; only the drivers restart
  } else if (game.phase === 'turn') {
    if (seatBotControlled(game.seats[game.turn])) botTakeTurn(game, game.turn);
    // if it is the human's own turn there is nothing to kick — he just plays
  } else if (game.phase === 'roundEnd') {
    later(game, 14000, () => advanceRound(game));
  }
  broadcastRoom(game.room);
}

function newGame(room) {
  const game = {
    room, mode: room.mode, round: 1, dealer: crypto.randomInt(4), phase: 'arrange',
    seats: room.seats, deck: [], discardPile: [], lastDiscard: null, lastDiscardTaker: null, lastDiscardKind: null, flipId: null, flipCard: null, liveDiscardId: null, flipBeat: false,
    turn: -1, stage: null, playsLeft: 0, laidThisTurn: false, drawnId: null, drawnFromPile: false, mustDeck: false,
    window: null, outSeat: -1, endReason: null, timers: [], paused: false, track: { takes: {}, knockInterest: {}, discards: [] },
    snapshots: [], ended: false,
  };
  game.seats.forEach(s => { s.total = 0; s.roundScores = []; s.jokersUsed = 0; s.quit = s.quit && false; s.rematch = false; clearAwayTimers(s); });
  return game;
}
function startGame(room) {
  room.game = newGame(room);
  room.phase = 'game';
  startRound(room.game);
  broadcastRoom(room);
}
function startRound(game) {
  clearGameTimers(game);
  game.phaseStartedAt = Date.now();
  game.seats.forEach(s => clearIdleTimer(s));
  game.deck = buildDeck();
  game.discardPile = [];
  game.lastDiscard = null;
  game.lastDiscardTaker = null;
  game.lastDiscardKind = null;
  game.liveDiscardId = null;
  game.flipId = null;
  game.flipCard = null;
  game.window = null;
  game.outSeat = -1;
  game.endReason = null;
  game.phase = 'arrange';
  game.stage = null;
  if (game.round > 1) game.dealer = (game.dealer + 1) % 4;
  game.seats.forEach(s => {
    s.hand = game.deck.splice(0, 11);
    s.down = false; s.piles = []; s.ready = seatBotControlled(s);
  });
  // arrange is not turn-scoped: every human seat's idle clock starts
  // with the phase (multiplayer only — armIdleTimer gates the rest)
  game.seats.forEach((s, i) => armIdleTimer(game.room, i));
  game.track = { takes: {}, knockInterest: {}, discards: [] };
  // bots "ready" after a human-like beat
  later(game, R(1200, 3000), () => { if (game.phase === 'arrange') maybeFlip(game); });
}
function allHumansReady(game) {
  return game.seats.every(s => seatBotControlled(s) || s.ready);
}
function maybeFlip(game) {
  if (game.paused) return;
  if (game.phase !== 'arrange' || !allHumansReady(game)) return;
  doFlip(game);
}
function doFlip(game) {
  // a joker may never be the opener: shuffle it back and flip again
  for (let guard = 0; guard < 60; guard++) {
    const c = game.deck.pop();
    if (c.joker) { game.deck.splice(crypto.randomInt(game.deck.length + 1), 0, c); continue; }
    game.flipCard = c; break;
  }
  // the flip card populates the readout immediately, labelled as the flip;
  // it is also the one LIVE pile card until a discard covers it
  if (game.flipCard) {
    game.lastDiscard = game.flipCard;
    game.lastDiscardKind = 'flip';
    game.lastDiscardTaker = null;
    game.flipId = game.flipCard.id;
    game.liveDiscardId = game.flipCard.id;
  }
  game.phase = 'flip';
  broadcastRoom(game.room);
  kickFlip(game);
}
/* (Re)arm the flip phase: the reveal beat, bot flip-race decisions, and
   the no-knock timeout. Used by doFlip and by resumeGame — game timers
   do not survive a pause, so a resumed flip phase needs its drivers
   re-kicked (the beat is re-armed too, so a resumed race also gives the
   table a moment to see the card). The beat-clearing timer is armed
   LAST so the no-knock timeout keeps its slot in the timer queue. */
function kickFlip(game) {
  game.flipBeat = true; // no knock of any kind is accepted during the beat
  game.seats.forEach((s, i) => {
    if (!seatBotControlled(s)) return; // human-driven seats knock for themselves
    later(game, FLIP_BEAT_MS + R(BOT_FLIP_MIN_MS, BOT_FLIP_MAX_MS), () => {
      if (game.phase !== 'flip') return;
      if (!seatBotControlled(s)) return; // reclaimed since the race was armed
      if (assessClaim(game, i, game.flipCard, 'flip')) flipKnock(game, i);
    });
  });
  later(game, 7000, () => {
    if (game.phase !== 'flip') return;
    // nobody knocked: player left of dealer chooses flip card or deck
    const first = (game.dealer + 1) % 4;
    game.discardPile.push(game.flipCard);
    // the readout keeps showing the flip card while it sits as the pile top
    const fc = game.flipCard; game.flipCard = null;
    beginTurn(game, first, { canTakeFlip: fc });
    broadcastRoom(game.room);
  });
  later(game, FLIP_BEAT_MS, () => { game.flipBeat = false; });
}
function flipKnock(game, seatIdx) {
  if (game.phase !== 'flip') return;
  if (game.flipBeat) return; // reveal beat: a knock now is ignored, not queued
  const s = game.seats[seatIdx];
  const c = game.flipCard; game.flipCard = null;
  s.hand.push(c);
  // during the flip phase the card is not on the pile yet (it is only pushed
  // there if nobody knocks), but remove it defensively so the card can never
  // exist in the winner's hand and on the pile at the same time
  takeFromPile(game, c);
  if (game.liveDiscardId === c.id) game.liveDiscardId = null; // the live card was taken
  if (game.lastDiscard && game.lastDiscard.id === c.id) game.lastDiscardTaker = seatIdx;
  trackTake(game, seatIdx, c);
  beginTurn(game, seatIdx, { drawnId: c.id, drawnFromPile: true });
  broadcastRoom(game.room);
}
function trackTake(game, seat, card) {
  (game.track.takes[seat] = game.track.takes[seat] || []).push({ rank: card.rank, suit: card.suit, joker: card.joker });
}
function beginTurn(game, seatIdx, opts = {}) {
  game.phase = 'turn';
  game.turn = seatIdx;
  game.playsLeft = 3;
  game.laidThisTurn = false;
  game.drawnId = opts.drawnId || null;
  game.drawnFromPile = !!opts.drawnFromPile;
  game.mustDeck = !!opts.mustDeck;
  game.flipAvailable = opts.canTakeFlip || null;
  game.stage = opts.drawnId ? 'act' : 'draw';
  game.turnStartedAt = Date.now();
  // the idle clock belongs to whoever is now playing: every seat's
  // timer clears (the previous player's turn is over), then the new
  // turn seat's arms — multiplayer humans only (see armIdleTimer)
  game.seats.forEach(s => clearIdleTimer(s));
  armIdleTimer(game.room, seatIdx);
  const s = game.seats[seatIdx];
  if (seatBotControlled(s)) botTakeTurn(game, seatIdx);
}
function currentContract(game) { return CONTRACTS[game.round - 1]; }

function openWindow(game, card, discarder) {
  game.phase = 'window';
  const nextSeat = (discarder + 1) % 4;
  game.window = { card, discarder, nextSeat, knocks: new Map(), resolved: false, endsAt: Date.now() + 5000 };
  broadcastRoom(game.room);
  kickWindow(game);
}
/* (Re)arm the knock window: bot MINE!/knock decisions plus the 5-second
   resolution timer. Used by openWindow and by resumeGame — a resumed
   window keeps the knocks already registered in window.knocks; only its
   drivers restart, with a fresh full 5s on the clock. */
function kickWindow(game) {
  const w = game.window;
  if (!w || w.resolved) return;
  const card = w.card, discarder = w.discarder;
  game.seats.forEach((s, i) => {
    if (i === discarder || !seatBotControlled(s)) return;
    if (i === w.nextSeat) {
      // human-slow MINE!: the bot "notices" the card well after the
      // window opens; clamped so the decision still lands before the
      // 5-second window expires and the resolution timer fires
      later(game, Math.min(R(BOT_MINE_MIN_MS, BOT_MINE_MAX_MS), 4400), () => {
        if (!game.window || game.window.resolved) return;
        if (!seatBotControlled(s)) return; // reclaimed since the window opened
        if (assessClaim(game, i, card, 'mine')) resolveMine(game, i);
      });
    } else if (!s.down) {
      later(game, Math.min(R(BOT_KNOCK_MIN_MS, BOT_KNOCK_MAX_MS), 4600), () => {
        if (!game.window || game.window.resolved) return;
        if (!seatBotControlled(s)) return;
        if (assessClaim(game, i, card, 'knock')) registerKnock(game, i);
      });
    }
  });
  w.endsAt = Date.now() + 5000;
  later(game, 5000, () => {
    if (!game.window || game.window.resolved) return;
    resolveWindow(game);
  });
}
function registerKnock(game, seatIdx) {
  const w = game.window;
  if (!w || w.resolved || game.phase !== 'window') return false;
  if (seatIdx === w.discarder || seatIdx === w.nextSeat) return false;
  const kSeat = game.seats[seatIdx];
  if (kSeat.down && seatBotControlled(kSeat)) return false; // down AI never knock; down humans still may
  if (!w.knocks.has(seatIdx)) {
    w.knocks.set(seatIdx, Date.now());
    (game.track.knockInterest[seatIdx] = game.track.knockInterest[seatIdx] || []).push({ rank: w.card.rank, suit: w.card.suit, joker: w.card.joker });
    broadcastRoom(game.room);
  }
  return true;
}
/* A card taken off the discard pile must leave the pile exactly once —
   otherwise the same card id lives in a hand AND on the pile at the
   same time (true duplication). The taken card is
   the pile top, so match by id searching from the top end. The readout
   state (lastDiscard / lastDiscardTaker) is separate and is NOT touched:
   it keeps showing the taken card with its taker credited. */
function takeFromPile(game, card) {
  for (let i = game.discardPile.length - 1; i >= 0; i--) {
    if (game.discardPile[i].id === card.id) { game.discardPile.splice(i, 1); return true; }
  }
  return false;
}
function resolveMine(game, seatIdx) {
  const w = game.window;
  if (!w || w.resolved) return;
  w.resolved = true;
  const s = game.seats[seatIdx];
  s.hand.push(w.card);
  takeFromPile(game, w.card);
  if (game.liveDiscardId === w.card.id) game.liveDiscardId = null; // taken: nothing on the pile is live now
  if (game.lastDiscard && game.lastDiscard.id === w.card.id) game.lastDiscardTaker = seatIdx;
  trackTake(game, seatIdx, w.card);
  game.window = null;
  beginTurn(game, seatIdx, { drawnId: w.card.id, drawnFromPile: true });
  broadcastRoom(game.room);
}
function resolveWindow(game) {
  const w = game.window;
  if (!w || w.resolved) return;
  w.resolved = true;
  if (typeof recordKnockWindow === 'function') recordKnockWindow(game, w); // bot learning: count every eligible seat's knock decision
  // clockwise priority from the discarder
  let winner = -1;
  for (let step = 1; step <= 3; step++) {
    const idx = (w.discarder + step) % 4;
    if (idx === w.nextSeat) continue;
    if (w.knocks.has(idx)) { winner = idx; break; }
  }
  game.window = null;
  if (winner >= 0) {
    const s = game.seats[winner];
    s.hand.push(w.card);
    takeFromPile(game, w.card);
    if (game.liveDiscardId === w.card.id) game.liveDiscardId = null; // taken: the exposed card underneath stays dead
    if (game.lastDiscard && game.lastDiscard.id === w.card.id) game.lastDiscardTaker = winner;
    trackTake(game, winner, w.card);
    if (game.deck.length) s.hand.push(game.deck.pop()); // penalty card
    // NEW RULE (user, 2026-12-11): if the penalty card emptied the
    // deck, the round ends right here — the winner keeps both cards
    // (they count in the winner's points) and the next player's turn
    // never begins.
    if (!game.deck.length) { endRound(game, -1); return; }
    beginTurn(game, w.nextSeat, { mustDeck: true });
  } else {
    beginTurn(game, w.nextSeat, {});
  }
  broadcastRoom(game.room);
}
function doDiscard(game, seatIdx, cardId) {
  // B1: a discard is only legal on your own turn in the ACT stage —
  // the same gate its sibling actions carry (applyDraw requires the
  // 'draw' stage; applyLaydown/applyPilePlay require 'act'). Without
  // this, a raw client could discard straight from the draw stage,
  // shedding a card every turn without ever drawing.
  if (game.phase !== 'turn' || game.turn !== seatIdx || game.stage !== 'act') return false;
  const s = game.seats[seatIdx];
  const idx = s.hand.findIndex(c => c.id === cardId);
  if (idx < 0) return false;
  const card = s.hand[idx];
  // Shake-And-Bake: may not re-discard a card just picked up from the discard
  // pile (incl. flip/MINE!) unless holding the duplicate copy. A card drawn
  // from the deck may always be discarded on the same turn.
  if (game.drawnFromPile && game.drawnId === cardId) {
    const dup = s.hand.some(c => c.id !== cardId && !c.joker && !card.joker && c.rank === card.rank && c.suit === card.suit)
      || (card.joker && s.hand.some(c => c.id !== cardId && c.joker));
    if (!dup) return false;
  }
  const handBeforeLearn = s.hand.slice(); // bot learning: the pair state this discard was chosen from
  s.hand.splice(idx, 1);
  if (typeof recordDiscardChoice === 'function') recordDiscardChoice(game, seatIdx, handBeforeLearn, card);
  game.discardPile.push(card);
  game.lastDiscard = card;
  game.lastDiscardKind = 'discard';
  game.lastDiscardTaker = null;
  // the just-discarded card becomes the ONE live discard; whatever it
  // covers is dead forever from this moment (see liveDiscardId)
  game.liveDiscardId = card.id;
  game.track.discards.push({ rank: card.rank, suit: card.suit, joker: card.joker, by: seatIdx });
  if (!s.hand.length) { endRound(game, seatIdx); return true; }
  // NEW RULE (user, 2026-12-11): if the deck is empty, this discard is
  // the last play of the round — it lands, every hand is scored exactly
  // as it stands, and NO knock window opens on it. The deck can only
  // be empty here because the current turn's draw took its last card
  // (the knock-penalty path ends the round before any further turn
  // begins, and a window can only exist if the discard that opened it
  // landed with cards still in the deck).
  if (!game.deck.length) { endRound(game, -1); return true; }
  openWindow(game, card, seatIdx);
  return true;
}
function endRound(game, outSeat) {
  clearGameTimers(game);
  game.phase = 'roundEnd';
  game.outSeat = outSeat;
  // outSeat -1 is the deck-out ending (NEW RULE, 2026-12-11): nobody
  // went out, so nobody scores 0 — the `i === outSeat` test below never
  // matches -1 and every player counts their hand exactly as it stands.
  game.endReason = outSeat >= 0 ? 'out' : 'deck';
  game.window = null;
  game.seats.forEach((s, i) => {
    const pts = i === outSeat ? 0 : handPoints(s.hand);
    s.roundScores[game.round - 1] = pts;
    s.total += pts;
  });
  broadcastRoom(game.room);
  later(game, 14000, () => advanceRound(game));
}
function advanceRound(game) {
  if (game.phase !== 'roundEnd') return;
  if (game.round >= (game.mode === 'tutorial' ? 2 : 7)) { endGame(game); return; }
  game.round++;
  startRound(game);
  broadcastRoom(game.room);
}

/* ---------------- Actions (shared by humans and bots) ---------------- */
let pileSeq = 1;
function findPile(game, pileId) { return boardPiles(game).find(p => p.id === pileId) || null; }
function applyDraw(game, seatIdx, source) {
  const s = game.seats[seatIdx];
  if (game.phase !== 'turn' || game.turn !== seatIdx || game.stage !== 'draw') return false;
  // bot learning: what was on offer, and the hand it was judged against
  const learnHandBefore = s.hand.slice();
  let learnOffered = null;
  if (source === 'flip') learnOffered = game.flipAvailable;
  else if (game.liveDiscardId != null) { const t = game.discardPile[game.discardPile.length - 1]; if (t && t.id === game.liveDiscardId) learnOffered = t; }
  let card = null;
  if (source === 'flip') {
    if (!game.flipAvailable) return false;
    card = game.flipAvailable; game.flipAvailable = null;
    if (game.lastDiscard && game.lastDiscard.id === card.id) game.lastDiscardTaker = seatIdx;
    if (game.liveDiscardId === card.id) game.liveDiscardId = null; // the live flip card was taken
    // flip card also sits on top of the discard pile seed; remove it from there
    const di = game.discardPile.findIndex(c => c.id === card.id);
    if (di >= 0) game.discardPile.splice(di, 1);
  } else if (source === 'discard') {
    if (game.mustDeck || !game.discardPile.length) return false;
    const top = game.discardPile[game.discardPile.length - 1];
    // Only the newest discard is ever live. A covered discard is dead
    // FOREVER — even if the card covering it is taken and it becomes the
    // pile top again, it can never be drawn. Refuse anything but the live card.
    if (game.liveDiscardId == null || top.id !== game.liveDiscardId) return false;
    card = game.discardPile.pop();
    game.liveDiscardId = null; // taken: the card exposed underneath does NOT become live
    // the readout is sticky: it keeps showing the taken card with its taker
    // credited until the next discard — it never falls back to an older card
    if (game.lastDiscard && game.lastDiscard.id === card.id) game.lastDiscardTaker = seatIdx;
  } else {
    if (!game.deck.length) return false;
    card = game.deck.pop();
  }
  s.hand.push(card);
  game.drawnId = card.id;
  game.drawnFromPile = source !== 'deck'; // 'discard' and 'flip' are pile pickups
  if (typeof recordDrawDecision === 'function') recordDrawDecision(game, seatIdx, source, learnOffered, learnHandBefore); // bot learning
  game.stage = 'act';
  if (source !== 'deck') trackTake(game, seatIdx, card);
  // NEW RULE (user, 2026-12-11): the deck is never rebuilt from the
  // discard pile. If this draw took the deck's LAST card, nothing
  // special happens yet — the turn proceeds normally (lay down, pile
  // plays, then the discard), and the round ends the moment this
  // turn's discard lands (see doDiscard).
  return true;
}
function applyLaydown(game, seatIdx, groupsInput) {
  const s = game.seats[seatIdx];
  if (game.phase !== 'turn' || game.turn !== seatIdx || game.stage !== 'act' || s.down) return false;
  const grouping = validateGrouping(s.hand, currentContract(game), groupsInput);
  if (!grouping) return false;
  const usedIds = new Set();
  for (const g of grouping) {
    const byId = new Map(g.cards.map(c => [c.id, c]));
    const entries = g.assign.map(a => ({ card: byId.get(a.id), as: a.as, moves: 0 }));
    entries.sort((a, b) => a.as - b.as);
    const pile = { id: pileSeq++, type: g.type, entries };
    if (g.type === 'set') pile.rank = g.assign[0].as;
    else pile.suit = g.cards.find(c => !c.joker).suit;
    s.piles.push(pile);
    g.cards.forEach(c => { usedIds.add(c.id); if (c.joker) s.jokersUsed++; });
  }
  s.hand = s.hand.filter(c => !usedIds.has(c.id));
  s.down = true;
  game.laidThisTurn = true;
  game.playsLeft = 0;
  if (!s.hand.length) { endRound(game, seatIdx); }
  return true;
}
function allPlaysFor(game, seatIdx) {
  const s = game.seats[seatIdx];
  const plays = [];
  const piles = boardPiles(game);
  for (const card of s.hand) {
    for (const pile of piles) {
      for (const p of pilePlaysFor(card, pileView(pile))) {
        plays.push({ cardId: card.id, pileId: pile.id, ...p });
      }
    }
  }
  return plays;
}
/* Point value of a pile play for a bot: shedding the played card is
   worth its points. A run-replace is worth its card's points like any
   other play — the freed joker never enters the replacer's hand, it is
   re-homed inside the same pile at an end slot (see applyPilePlay), so
   the replace is a clean shed that also grows the run by one. */
function botPlayValue(game, seatIdx, play) {
  const s = game.seats[seatIdx];
  const card = s.hand.find(c => c.id === play.cardId);
  if (!card) return -1e9;
  return cardPoints(card);
}
/* The bot's pile plays, best first, with money-losing plays removed. */
function rankBotPlays(game, seatIdx) {
  return allPlaysFor(game, seatIdx)
    .map(p => ({ play: p, value: botPlayValue(game, seatIdx, p) }))
    .filter(x => x.value > 0)
    .sort((a, b) => b.value - a.value)
    .map(x => x.play);
}
function pileView(pile) {
  // adapter so pilePlaysFor can read entries uniformly
  return { type: pile.type, rank: pile.rank, suit: pile.suit, entries: pile.entries.map(e => ({ id: e.card.id, as: e.as, moves: e.moves, joker: e.card.joker })) };
}
function applyPilePlay(game, seatIdx, play) {
  const s = game.seats[seatIdx];
  if (game.phase !== 'turn' || game.turn !== seatIdx || game.stage !== 'act') return false;
  if (!s.down || game.laidThisTurn || game.playsLeft <= 0) return false;
  const ci = s.hand.findIndex(c => c.id === play.cardId);
  if (ci < 0) return false;
  const card = s.hand[ci];
  const pile = findPile(game, play.pileId);
  if (!pile) return false;
  const legal = pilePlaysFor(card, pileView(pile));
  const match = legal.find(p => p.kind === play.kind && (p.kind !== 'run-extend' || p.as === play.as) && (p.kind !== 'run-replace' || p.jokerId === play.jokerId));
  if (!match) return false;
  /* A run-replace frees the pile's joker, and the REPLACER chooses its
     new home (one of the run's end slots). The choice rides the play as
     jokerNewAs — the slot value the freed joker will represent. It is
     settled HERE, against the pile as it stands at this step, before
     anything mutates: a supplied choice outside the legal set rejects
     the play, and with two legal homes an unchosen play is rejected
     too. The only unchosen placement is the forced one — exactly one
     legal end (an ace-bounded run), where the joker simply goes there. */
  let jokerDest = null;
  if (match.kind === 'run-replace') {
    const opts = match.jokerNewAsOptions;
    if (play.jokerNewAs != null) {
      if (!opts.includes(play.jokerNewAs)) return false;
      jokerDest = play.jokerNewAs;
    } else if (opts.length === 1) {
      jokerDest = opts[0];
    } else {
      return false;
    }
  }
  s.hand.splice(ci, 1);
  if (card.joker) s.jokersUsed++;
  if (match.kind === 'set-add') {
    pile.entries.push({ card, as: pile.rank, moves: 0 });
  } else if (match.kind === 'run-extend') {
    pile.entries.push({ card, as: match.as, moves: 0 });
    pile.entries.sort((a, b) => a.as - b.as);
  } else if (match.kind === 'run-replace') {
    const jIdx = pile.entries.findIndex(e => e.card.id === match.jokerId);
    const jEntry = pile.entries[jIdx];
    pile.entries.splice(jIdx, 1);
    pile.entries.push({ card, as: jEntry.as, moves: 0 });
    pile.entries.push({ card: jEntry.card, as: jokerDest, moves: jEntry.moves + 1 });
    pile.entries.sort((a, b) => a.as - b.as);
  }
  game.playsLeft--;
  if (!s.hand.length) { endRound(game, seatIdx); }
  return true;
}
/* Batch pile plays: apply an ordered list of single-play descriptors
   (same shape as applyPilePlay's) against the EVOLVING board — plays
   interact, so each is validated at its own step (two cards can chain
   onto the same run; a joker replacement can reshape a run before the
   next card lands). ALL-OR-NOTHING: the board, hand, playsLeft and
   jokersUsed are snapshotted first and restored if any step is illegal,
   so a failed batch changes nothing at all. Lists longer than
   playsLeft, lists with duplicate cards, and cards not in hand are
   rejected up front. (With unique in-hand cards, the hand can only
   empty on the FINAL play, so endRound can never fire mid-batch and
   then need undoing; phase/totals are snapshotted anyway for safety.) */
function applyPilePlays(game, seatIdx, playsInput) {
  const s = game.seats[seatIdx];
  if (game.phase !== 'turn' || game.turn !== seatIdx || game.stage !== 'act') return false;
  if (!s.down || game.laidThisTurn) return false;
  if (!Array.isArray(playsInput) || !playsInput.length || playsInput.length > game.playsLeft) return false;
  const ids = playsInput.map(p => p && p.cardId);
  if (ids.some(id => id == null) || new Set(ids).size !== ids.length) return false;
  if (!ids.every(id => s.hand.some(c => c.id === id))) return false;
  const pileSnap = game.seats.map(seat => (seat.piles || []).map(p => p.entries.slice()));
  const handSnap = s.hand.slice();
  const playsSnap = game.playsLeft, jokersSnap = s.jokersUsed;
  const phaseSnap = game.phase, outSnap = game.outSeat;
  const totalsSnap = game.seats.map(seat => seat.total);
  const scoresSnap = game.seats.map(seat => (seat.roundScores || []).slice());
  for (const play of playsInput) {
    if (!applyPilePlay(game, seatIdx, play)) {
      game.seats.forEach((seat, si) => (seat.piles || []).forEach((p, pi) => { p.entries = pileSnap[si][pi]; }));
      s.hand = handSnap;
      game.playsLeft = playsSnap;
      s.jokersUsed = jokersSnap;
      game.phase = phaseSnap;
      game.outSeat = outSnap;
      game.seats.forEach((seat, si) => { seat.total = totalsSnap[si]; seat.roundScores = scoresSnap[si]; });
      return false;
    }
  }
  return true;
}

/* ---------------- End of game: records & rank ---------------- */
function placementMap(game) {
  const totals = game.seats.map(s => s.total);
  return totals.map(t => 1 + totals.filter(x => x < t).length);
}
/* ---------------- Monthly leaderboard reset (Kyle, 2026-12-28) ----
   On the 1st of every month at midnight — America/Boise, Kyle's
   midnight — every account's rank goes back to 0 and the monthly
   tally the leaderboards sort by starts fresh. Lifetime records (the
   Records page) are NOT touched. The reset is driven by a month key,
   not a timer alone, so it lands even if the server was asleep or
   mid-deploy at midnight: the first check after the month turns
   performs it, and a per-account lazy check covers the rest. */
function currentMonthKey(now) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Boise', year: 'numeric', month: '2-digit' }).formatToParts(now || new Date());
  return parts.find(p => p.type === 'year').value + '-' + parts.find(p => p.type === 'month').value;
}
function ensureMonthly(acct, mk) {
  mk = mk || currentMonthKey();
  if (!acct.monthly || acct.monthKey !== mk) { acct.monthly = newStats(); acct.monthKey = mk; }
  return acct.monthly;
}
function monthlyResetIfDue() {
  const mk = currentMonthKey();
  if (!store.leaderboardMonth) { store.leaderboardMonth = mk; saveStore(); return false; } // first ever run: adopt the current month, reset nothing
  if (store.leaderboardMonth === mk) return false;
  for (const acct of Object.values(store.accounts)) { acct.rank = 0; acct.monthly = newStats(); acct.monthKey = mk; }
  store.leaderboardMonth = mk;
  saveStore();
  console.log('Monthly leaderboard reset performed for ' + mk + ' — all ranks back to 0');
  return true;
}
/* The lifetime buckets summed into one stats bucket. */
function combinedStats(acct) {
  const out = newStats();
  for (const b of [acct.stats && acct.stats.single, acct.stats && acct.stats.multi]) {
    if (!b) continue;
    out.games += b.games || 0; out.first += b.first || 0; out.second += b.second || 0; out.third += b.third || 0; out.fourth += b.fourth || 0;
    out.lifetimePoints += b.lifetimePoints || 0; out.jokersUsed += b.jokersUsed || 0;
    if (b.lowestGame != null) out.lowestGame = out.lowestGame === null ? b.lowestGame : Math.min(out.lowestGame, b.lowestGame);
    if (b.highestGame != null) out.highestGame = out.highestGame === null ? b.highestGame : Math.max(out.highestGame, b.highestGame);
    if (b.highestRound != null) out.highestRound = out.highestRound === null ? b.highestRound : Math.max(out.highestRound, b.highestRound);
  }
  return out;
}
/* One-time migration (2026-12-28): the monthly tally only exists from
   v39 onward, so on its first boot every existing account's December
   board was empty — the board read the new monthly bucket, which had
   never heard of December's earlier games. The game launched in
   December 2026, so for this one month lifetime == monthly: seed each
   account's monthly bucket from its lifetime record. Gated to the
   launch month and run exactly once; later months start clean via
   the reset above and never pass through here. */
function monthlyBackfillOnce() {
  if (store.monthlyBackfillV1) return;
  store.monthlyBackfillV1 = true;
  if (currentMonthKey() === '2026-12') {
    for (const acct of Object.values(store.accounts)) { acct.monthly = combinedStats(acct); acct.monthKey = '2026-12'; }
    console.log('Monthly leaderboard backfilled from lifetime records for 2026-12');
  }
  saveStore();
}
/* One finished game into a stats bucket (used for BOTH the lifetime
   bucket and the monthly bucket, so the two can never drift apart). */
function applyGameStats(st, place, total, roundScores, jokersUsed) {
  st.games++;
  if (place === 1) st.first++; else if (place === 2) st.second++; else if (place === 3) st.third++; else st.fourth++;
  st.lifetimePoints += total;
  st.lowestGame = st.lowestGame === null ? total : Math.min(st.lowestGame, total);
  st.highestGame = st.highestGame === null ? total : Math.max(st.highestGame, total);
  const bestRound = Math.max(...roundScores.map(x => x || 0));
  st.highestRound = st.highestRound === null ? bestRound : Math.max(st.highestRound, bestRound);
  st.jokersUsed += jokersUsed;
}
function endGame(game) {
  clearGameTimers(game);
  // the inactivity clocks belonged to this game: a pending boot must
  // never fire into the lobby or a rematch (the drop branch below sets
  // penaltyApplied for anyone it penalizes here)
  game.seats.forEach(s => clearAwayTimers(s));
  game.paused = false;
  game.phase = 'gameEnd';
  game.ended = true;
  const places = placementMap(game);
  game.places = places;
  const deltaByPlace = { 1: 2, 2: 1, 3: -1, 4: -2 };
  if (game.mode !== 'tutorial') {
    const modeKey = game.mode === 'single' ? 'single' : 'multi';
    game.seats.forEach((s, i) => {
      if (!s.acct) return;
      const acct = store.accounts[s.acct];
      if (!acct) return;
      if (s.quit) return; // penalty already applied at quit time
      if (s.booted || s.penaltyApplied) return; // booted: the −2 already landed at boot time — never twice, and no record
      if (!s.connected && !s.isBot) {
        // dropped out (incl. substituted-but-not-booted): -2 rank, no record
        acct.rank = Math.max(0, acct.rank - 2);
        s.penaltyApplied = true;
        return;
      }
      const place = places[i];
      applyGameStats(acct.stats[modeKey], place, s.total, s.roundScores, s.jokersUsed); // lifetime records
      applyGameStats(ensureMonthly(acct), place, s.total, s.roundScores, s.jokersUsed); // this month's leaderboard tally
      acct.rank = Math.min(100, Math.max(0, acct.rank + (deltaByPlace[place] || 0)));
    });
    saveStore();
    if (typeof updateLearning === 'function') updateLearning(); // bot learning: one gentle end-of-game nudge toward the human rates
    if (typeof saveLearn === 'function') saveLearn();
  }
  broadcastRoom(game.room);
}
function applyQuitPenalty(acctUsername) {
  const acct = store.accounts[acctUsername];
  if (acct) { acct.rank = Math.max(0, acct.rank - 2); saveStore(); }
}

/* ---------------- Bot AI ---------------- */
function interestOf(game, seatIdx) {
  const items = [...(game.track.takes[seatIdx] || []), ...(game.track.knockInterest[seatIdx] || [])];
  return items;
}
/* Does a seat's tracked interest signal real interest in `card`? Judged
   against the CURRENT contract (Chelsey's catch, 2026-12-24): a rank
   match only means something when the contract has a set, and a
   suit-proximity match only when it has a run. Before this, the suit
   term fired in every round, so in a sets round a bot would protect a
   10♦ over a 10♠ merely because somebody once took a 9♦. */
function interestMatches(game, interest, card) {
  const hasSet = contractHas(game, 'set'), hasRun = contractHas(game, 'run');
  return interest.some(it => !it.joker && (
    (hasSet && it.rank === card.rank) ||
    (hasRun && it.suit === card.suit && Math.abs(it.rank - card.rank) <= 2)));
}

/* ---------------- Bot learning (Kyle, 2026-12-25) ----------------
   The bots LEARN from human players, collectively and permanently:
   public decisions humans make at knock windows, draws, and discards
   are counted in aggregate, the same decisions are counted for bots,
   and at the end of each completed game the knobs below are nudged —
   GENTLY, by Kyle's order — toward the human rates. Small steps only,
   hard bounds on total drift, and a gap too large for gentle steps is
   flagged for Kyle's decision instead of chased. Only public
   decisions are counted, and the knobs are global tendencies, never
   per-game information. Tutorial games are excluded (people are
   learning the game themselves there). Every record function is
   wrapped so a learning bug can never break a game. */
function newLearnCounters() { return { knockPairOpp: 0, knockPairYes: 0, drawPairOpp: 0, drawPairYes: 0, pairOpp: 0, pairYes: 0 }; }
function defaultLearn() { return { v: 1, knockAdj: 0, drawAdj: 0, pairKeepAdj: 0, win: { human: newLearnCounters(), bot: newLearnCounters() }, totals: { human: newLearnCounters(), bot: newLearnCounters() }, flags: {}, games: 0 }; }
let LEARN = defaultLearn();
const LEARN_MIN_SAMPLES = 60; // per side, per knob, before that knob may move
const LEARN_FLAG_GAP = 0.35;  // a rate gap this big is flagged for Kyle, never chased
function learnKind(game, seatIdx) { return seatBotControlled(game.seats[seatIdx]) ? 'bot' : 'human'; }
/* What is `card` to the holder of `hand`, in the language the knobs
   speak? 'completes' (finishes the laydown), 'pair' (matches a rank in
   hand), 'prox' (suit proximity), 'joker', or 'none'. */
function classifyFor(hand, contract, card) {
  if (card.joker) return 'joker';
  if (!findGroupings(hand, contract).length && findGroupings([...hand, card], contract).length) return 'completes';
  if (hand.some(c => !c.joker && c.rank === card.rank)) return 'pair';
  if (hand.some(c => !c.joker && c.suit === card.suit && c.rank !== card.rank && Math.abs(c.rank - card.rank) <= 2)) return 'prox';
  return 'none';
}
function learnBump(game, seatIdx, key, yes) {
  const kind = learnKind(game, seatIdx);
  for (const bag of [LEARN.win[kind], LEARN.totals[kind]]) { bag[key + 'Opp']++; if (yes) bag[key + 'Yes']++; }
}
/* A discard window just resolved: every eligible seat (not the
   discarder, not the next player — they hold MINE!, and not down) had
   a knock opportunity on the window card. Windows cut short by MINE!
   never reach here, so only full windows are counted. */
function recordKnockWindow(game, w) {
  try {
    if (game.mode === 'tutorial' || !w) return;
    for (let step = 1; step <= 3; step++) {
      const idx = (w.discarder + step) % 4;
      if (idx === w.nextSeat) continue;
      const s = game.seats[idx];
      if (!s || s.down) continue;
      if (classifyFor(s.hand, currentContract(game), w.card) !== 'pair') continue;
      learnBump(game, idx, 'knockPair', w.knocks.has(idx));
    }
  } catch (e) { /* learning must never break a game */ }
}
/* A draw decision: the seat took the offered card (discard or flip)
   or drew from the deck while an offer was live. Forced draws
   (mustDeck, after a knock win) are not decisions and are not
   counted. Only pair-maker offers feed the draw knob. */
function recordDrawDecision(game, seatIdx, source, offered, handBefore) {
  try {
    if (game.mode === 'tutorial' || game.mustDeck || !offered) return;
    const s = game.seats[seatIdx];
    if (!s || s.down) return;
    if (classifyFor(handBefore, currentContract(game), offered) !== 'pair') return;
    learnBump(game, seatIdx, 'drawPair', source !== 'deck');
  } catch (e) { /* learning must never break a game */ }
}
/* A discard by a not-down player who held at least one pair: did they
   break a pair to make it? */
function recordDiscardChoice(game, seatIdx, handBefore, card) {
  try {
    if (game.mode === 'tutorial' || card.joker) return;
    const s = game.seats[seatIdx];
    if (!s || s.down) return;
    const ranks = {};
    for (const c of handBefore) if (!c.joker) ranks[c.rank] = (ranks[c.rank] || 0) + 1;
    if (!Object.values(ranks).some(n => n >= 2)) return; // held no pair: no decision to learn from
    learnBump(game, seatIdx, 'pair', (ranks[card.rank] || 0) >= 2);
  } catch (e) { /* learning must never break a game */ }
}
function learnRate(bag, key) { const o = bag[key + 'Opp'] || 0; return o ? (bag[key + 'Yes'] || 0) / o : null; }
/* One knob's end-of-game nudge: a SMALL step toward the human rate,
   only when both sides produced enough fresh samples. The step is
   capped per game, total drift is bounded, a gap beyond
   LEARN_FLAG_GAP is flagged rather than chased, and the knob's
   sample window resets either way once it was judged. */
function learnNudge(knob, key, step, bound, label) {
  const hw = LEARN.win.human, bw = LEARN.win.bot;
  if ((hw[key + 'Opp'] || 0) < LEARN_MIN_SAMPLES || (bw[key + 'Opp'] || 0) < LEARN_MIN_SAMPLES) return;
  const h = learnRate(hw, key), b = learnRate(bw, key);
  const gap = h - b;
  if (Math.abs(gap) >= LEARN_FLAG_GAP) {
    LEARN.flags[knob] = label + ': humans ' + Math.round(h * 100) + '% vs bots ' + Math.round(b * 100) + '% — a big gap. Gentle nudges only until Kyle weighs in.';
  } else delete LEARN.flags[knob];
  if (Math.abs(gap) >= 0.03) {
    const move = Math.min(step, Math.abs(gap) * 0.1) * Math.sign(gap);
    LEARN[knob] = Math.max(-bound, Math.min(bound, LEARN[knob] - move));
  }
  hw[key + 'Opp'] = 0; hw[key + 'Yes'] = 0; bw[key + 'Opp'] = 0; bw[key + 'Yes'] = 0;
}
function updateLearning() {
  learnNudge('knockAdj', 'knockPair', 0.02, 0.25, 'Knock rate for pair-makers');
  learnNudge('drawAdj', 'drawPair', 0.02, 0.15, 'Take rate for pair-makers at the draw');
  learnNudge('pairKeepAdj', 'pair', 0.05, 0.6, 'Pair-breaking on discards');
  LEARN.games++;
}
function learnSummary() {
  const t = LEARN.totals;
  const pct = (bag, key) => { const r = learnRate(bag, key); return r == null ? null : Math.round(r * 100); };
  return {
    knockAdj: LEARN.knockAdj, drawAdj: LEARN.drawAdj, pairKeepAdj: LEARN.pairKeepAdj, games: LEARN.games,
    human: { knockPair: pct(t.human, 'knockPair'), drawPair: pct(t.human, 'drawPair'), pairBreak: pct(t.human, 'pair') },
    bot: { knockPair: pct(t.bot, 'knockPair'), drawPair: pct(t.bot, 'drawPair'), pairBreak: pct(t.bot, 'pair') },
    flags: Object.values(LEARN.flags),
  };
}
function cardUsefulness(game, seatIdx, card) {
  const s = game.seats[seatIdx];
  if (card.joker) return 3;
  if (s.down) {
    const piles = boardPiles(game);
    for (const p of piles) if (pilePlaysFor(card, pileView(p)).length) return 3;
    return 0;
  }
  const hand2 = [...s.hand, card];
  if (!findGroupings(s.hand, currentContract(game)).length && findGroupings(hand2, currentContract(game)).length) return 3;
  /* Speculative value is plan value, and a plan is only worth something
     while it can still happen (Fix 1): copy accounting (see
     accountedNaturals / setPlanLive / runPlanLiveForPair) zeroes the
     pair-maker and suit-proximity values when every plan the card feeds
     is publicly dead. The completion value above (3) uses cards already
     in hand and is never discounted. */
  const acc = accountedNaturals(game, hand2);
  let u = 0;
  if (s.hand.some(c => !c.joker && c.rank === card.rank)) {
    if (setPlanLive(game, hand2, card.rank, acc)) u = Math.max(u, 1.1);
  }
  const prox = s.hand.filter(c => !c.joker && c.suit === card.suit && Math.abs(c.rank - card.rank) <= 2 && c.rank !== card.rank);
  if (prox.length && prox.some(pc => runPlanLiveForPair(game, hand2, card, pc, acc))) u = Math.max(u, 0.7);
  return u;
}
/* Desperation (Kyle, 2026-12-20): bots used to play the same safe game
   no matter the standings. Now the further a bot sits behind the score
   leader, the more it gambles — and the same points gap counts more in
   later rounds, when there is less time left to claw it back. 0 = tied
   for the lead (the old safe game); 1 = maximum gamble. Points are bad,
   so "behind" means a HIGHER total than the leader's. */
function botDesperation(game, seatIdx) {
  const totals = game.seats.map(x => x.total);
  const gap = totals[seatIdx] - Math.min(...totals);
  if (gap <= 0) return 0;
  return Math.min(1, gap * (1 + 0.15 * (game.round - 1)) / 60);
}
function assessClaim(game, seatIdx, card, kind) {
  const s = game.seats[seatIdx];
  if (!card) return false;
  if (kind === 'knock' && s.down) return false; // down AI never knocks
  const d = botDesperation(game, seatIdx);
  const u = cardUsefulness(game, seatIdx, card);
  /* LAY DOWN FIRST (Kyle, 2026-12-25): laying down is the bot's main
     goal — if this card completes the contract, the bot takes it,
     always. No exposure math, no fat-hand refusal, no threshold: a
     50-point joker that puts the bot down is worth more than any
     points it might get stuck with, because a bot that isn't down
     can't win the round at all. (Checked directly with findGroupings
     rather than via u: cardUsefulness also returns 3 for any joker,
     and a bare joker that completes nothing earns no free pass.) */
  if (!s.down && !findGroupings(s.hand, currentContract(game)).length
      && findGroupings([...s.hand, card], currentContract(game)).length) return true;
  // a fat hand is a liability: a not-down player who keeps hoarding can never
  // shed down to the contract. Only a laydown-completing card justifies a knock then.
  if (kind === 'knock' && s.hand.length >= 13 && u < 3 && !(d >= 0.6 && u >= 1.1)) return false;
  const others = game.seats.filter((x, i) => i !== seatIdx);
  const minOther = Math.min(...others.map(x => x.hand.length));
  const endRisk = minOther <= 2 ? 1.0 : minOther <= 4 ? 0.6 : 0.3;
  const cost = cardPoints(card) + (kind === 'knock' ? 9 : 0);
  const exposure = cost * endRisk * (handPoints(s.hand) > 60 ? 1.3 : 1) / 10 * (1 - 0.6 * d); // desperation shrugs off the stuck-with-it cost
  // denial: who would get the card free?
  let freeSeat = -1;
  if (kind === 'knock' && game.window) freeSeat = game.window.nextSeat;
  if (kind === 'flip') freeSeat = (game.dealer + 1) % 4;
  let denial = 0;
  if (freeSeat >= 0 && freeSeat !== seatIdx) {
    const totals = game.seats.map(x => x.total);
    const leader = totals.indexOf(Math.min(...totals));
    if (leader === freeSeat) {
      const interest = interestOf(game, freeSeat);
      const plausible = card.joker || interestMatches(game, interest, card);
      if (plausible) denial = 1.6;
    }
  }
  /* Knock discipline (Fix 3): a PENALTY knock for a high card (10+
     points) on speculation alone (u < 3 — the card completes nothing
     for the bot) is refused unless taking it also denies the free-taker
     something real, judged on public information only: the free-taker
     is the score leader or is down, AND the card plausibly serves them
     — it matches their tracked interest (takes / knock interest), or,
     when they are down, it plays on a board pile (botGiftTo's test
     against their own piles included via the board-wide check). When
     in doubt, refuse: the bot keeps its 9-point penalty card and its
     points. Free takes (mine / draw / flip) are not gated here.
     Desperation waiver (Kyle, 2026-12-20): at d >= 0.5 the deny-strong
     requirement drops when the card feeds a live plan (u >= 0.7 — the
     plan-liveness accounting has already zeroed dead plans), because a
     bot that far behind has to gamble to get down. */
  if (kind === 'knock' && u < 3 && cardPoints(card) >= 10) {
    let denyStrong = false;
    if (freeSeat >= 0 && freeSeat !== seatIdx) {
      const f = game.seats[freeSeat];
      const totals = game.seats.map(x => x.total);
      const leader = totals.indexOf(Math.min(...totals));
      if (leader === freeSeat || f.down) {
        if (f.down) denyStrong = botGiftTo(game, card, freeSeat)
          || boardPiles(game).some(p => pilePlaysFor(card, pileView(p)).length > 0);
        else denyStrong = interestMatches(game, interestOf(game, freeSeat), card);
      }
    }
    if (!denyStrong && !(d >= 0.5 && u >= 0.7)) return false;
  }
  const burden = Math.max(0, s.hand.length - 11) * 0.35; // every extra card is dead weight
  let score = u * 2 + denial - exposure - burden; // no random wobble (intelligence pass, 2026-12-23): the bot plays its math, not a dice roll
  if ((kind === 'knock' || kind === 'flip') && !s.down && u >= 1.1) score += 0.5; // needs to get down: a contract-building card is worth the gamble (Kyle, 2026-12-20)
  if (kind === 'knock' && game.round >= 5 && cardPoints(card) <= 4 && s.hand.length <= 12) score += 0.7; // cheap penalty-card gamble late
  const threshold = kind === 'knock' ? 1.6 - 0.8 * d + LEARN.knockAdj : kind === 'flip' ? 0.9 : 0.5 + LEARN.drawAdj; // bots knock far more than they used to (was 2.1); desperation lowers the bar further; LEARN terms are the learned-from-humans drift (2026-12-25)
  return score > threshold;
}
function chooseBotGrouping(game, seatIdx) {
  const s = game.seats[seatIdx];
  const groupings = findGroupings(s.hand, currentContract(game));
  if (!groupings.length) return null;
  const boardRanks = new Set(), boardSuits = new Set();
  boardPiles(game).forEach(p => { if (p.type === 'set') boardRanks.add(p.rank); else boardSuits.add(p.suit); });
  let best = null, bestScore = -1e9;
  for (const g of groupings) {
    let score = 0;
    const usedIds = new Set();
    g.forEach(gr => gr.cards.forEach(c => usedIds.add(c.id)));
    for (const gr of g) {
      if (gr.type === 'set' && boardRanks.has(gr.assign[0].as)) score -= 4; // avoid duplicating the board
      if (gr.type === 'run' && boardSuits.has(gr.cards.find(c => !c.joker).suit)) score -= 2;
    }
    // leftover extenders are valuable
    const left = s.hand.filter(c => !usedIds.has(c.id));
    for (const gr of g) {
      if (gr.type === 'set') { if (left.some(c => !c.joker && c.rank === gr.assign[0].as)) score += 2; }
      else {
        const suit = gr.cards.find(c => !c.joker).suit;
        const asVals = gr.assign.map(a => a.as);
        if (left.some(c => !c.joker && c.suit === suit && (asVals.includes(c.rank - 1) || asVals.includes(c.rank + 1) || (c.rank === 1 && asVals.includes(13))))) score += 2;
      }
    }
    score -= handPoints(left) / 6; // what's left in hand is what you score — it outweighs almost everything (intelligence pass, 2026-12-23: was /20)
    if (score > bestScore) { bestScore = score; best = g; }
  }
  return best;
}
function cardsInAnyGroup(hand, contract) {
  // heuristic for bots: which cards belong to at least one valid single group
  const inGroup = new Set();
  const jokers = hand.filter(c => c.joker);
  const needSet = contract.some(s => s.t === 'set');
  const needRun = contract.some(s => s.t === 'run');
  if (needSet) {
    const byRank = {};
    hand.filter(c => !c.joker).forEach(c => { (byRank[c.rank] = byRank[c.rank] || []).push(c); });
    for (const r of Object.keys(byRank)) {
      if (byRank[r].length + jokers.length >= 3 && byRank[r].length >= 1) {
        byRank[r].forEach(c => inGroup.add(c.id));
        if (byRank[r].length < 3) jokers.forEach(c => inGroup.add(c.id));
      }
    }
  }
  if (needRun) {
    for (const s of SUITS) {
      const cards = hand.filter(c => !c.joker && c.suit === s);
      const ranks = new Set(cards.map(c => c.rank));
      for (let lo = 1; lo <= 11; lo++) {
        let present = 0;
        for (let v = lo; v <= lo + 3; v++) if (ranks.has(v === 14 ? 1 : v) && !(v === 14 && ranks.has(14))) present++;
        // count distinct naturals fitting the window (ace fits lo=1 as 1, or hi=14 as 14)
        const fit = cards.filter(c => { const opts = c.rank === 1 ? [1, 14] : [c.rank]; return opts.some(o => o >= lo && o <= lo + 3); });
        const distinct = new Set(fit.map(c => c.rank)).size;
        if (distinct + jokers.length >= 4 && distinct >= 2) {
          fit.forEach(c => inGroup.add(c.id));
          if (distinct < 4) jokers.forEach(c => inGroup.add(c.id));
        }
      }
    }
  }
  return inGroup;
}
/* ---------------- Dead-plan accounting & round pressure (Fixes 1-2) ----
   Bots used to value and protect PLANS — a pair, two cards toward a
   run — forever, blind to whether the cards that would complete the
   plan were already publicly gone. These helpers give the bot the same
   card counting a human at the table does: with two decks there are 8
   natural copies of every rank and 2 of every suit-rank slot, and a
   copy is ACCOUNTED once it is publicly located — in the bot's own
   hand, locked into a board pile (natural entries only; a joker in a
   pile represents a rank but is not a natural copy of it), or recorded
   in game.track.discards. Opponents' hands are never counted (hidden
   information stays hidden). */
function accountedNaturals(game, hand) {
  const byRank = new Map(), bySlot = new Map();
  const add = c => {
    if (!c || c.joker) return;
    byRank.set(c.rank, (byRank.get(c.rank) || 0) + 1);
    const k = c.suit + ':' + c.rank;
    bySlot.set(k, (bySlot.get(k) || 0) + 1);
  };
  (hand || []).forEach(add);
  game.seats.forEach(seat => (seat.piles || []).forEach(p => p.entries.forEach(e => add(e.card))));
  (((game.track || {}).discards) || []).forEach(add);
  return { byRank, bySlot };
}
/* Does the current contract contain a group of this type? A pair in a
   round whose contract has no set is not set material at all, and a run
   plan in a set-only round is not a plan (Fix 1c). An unknown contract
   shape (test stubs) stays permissive rather than killing plans. */
function contractHas(game, type) {
  const c = currentContract(game);
  if (!Array.isArray(c)) return true;
  return c.some(sp => sp.t === type);
}
function asValues(card) { return card.rank === 1 ? [1, 14] : [card.rank]; }
/* Is the SET plan on `rank` still completable? With h naturals and j
   jokers of the rank in hand, the plan still needs need = 3 - h - j
   more naturals (0 means the group is already complete in hand — done,
   not a plan, and always "live"). It is DEAD when the naturals still
   publicly unaccounted for (8 minus the accounted tally, which includes
   the hand itself) are fewer than the plan needs. */
function setPlanLive(game, hand, rank, acc) {
  if (!contractHas(game, 'set')) return false;
  const h = hand.filter(c => !c.joker && c.rank === rank).length;
  const j = hand.filter(c => c.joker).length;
  const need = Math.max(0, 3 - h - j);
  if (!need) return true;
  return (8 - (acc.byRank.get(rank) || 0)) >= need;
}
/* Is the RUN window (suit, slots lo..lo+3) still completable from
   `hand`? A slot the hand does not already cover is a DEAD END when
   both natural copies of that suit-rank are publicly accounted and no
   joker is left to cover it; the window is dead when its dead ends
   outnumber the jokers in hand. Slots whose natural is merely unseen
   (in the deck or a hidden hand) stay live — only public certainty
   kills a plan. */
function runWindowLive(game, hand, suit, lo, acc) {
  if (!contractHas(game, 'run')) return false;
  const covered = new Set();
  for (const c of hand) {
    if (c.joker || c.suit !== suit) continue;
    for (const v of asValues(c)) if (v >= lo && v <= lo + 3) covered.add(v);
  }
  const jokers = hand.filter(c => c.joker).length;
  let deadEnds = 0;
  for (let v = lo; v <= lo + 3; v++) {
    if (covered.has(v)) continue;
    const rank = v === 14 ? 1 : v;
    if ((acc.bySlot.get(suit + ':' + rank) || 0) >= 2) deadEnds++;
  }
  return deadEnds <= jokers;
}
/* Do cards A and B (same suit) share at least one LIVE run window? The
   run plan a proximity pair feeds is any 4-window containing both
   cards' slots; the plan is dead only when every such window is. */
function runPlanLiveForPair(game, hand, cardA, cardB, acc) {
  if (cardA.suit !== cardB.suit) return false;
  for (let lo = 1; lo <= 11; lo++) {
    const inW = v => v >= lo && v <= lo + 3;
    if (!asValues(cardA).some(inW) || !asValues(cardB).some(inW)) continue;
    if (runWindowLive(game, hand, cardA.suit, lo, acc)) return true;
  }
  return false;
}
/* cardsInAnyGroup marks cards belonging to a single group completable
   from the hand itself (naturals + jokers in hand reach the group
   size). Such a group needs no future card, so copy accounting can
   never call it dead; the liveness gate is applied anyway, group by
   group, so the rule stays uniform — a marked set group is live iff
   setPlanLive says so (an in-hand group has need 0), a marked run
   group iff its window is live. */
function liveSingleGroupIds(game, seatIdx, acc) {
  const s = game.seats[seatIdx];
  const all = cardsInAnyGroup(s.hand, currentContract(game));
  if (!all.size) return all;
  const out = new Set();
  const jokers = s.hand.filter(c => c.joker).length;
  if (contractHas(game, 'set')) {
    const byRank = {};
    s.hand.filter(c => !c.joker).forEach(c => { (byRank[c.rank] = byRank[c.rank] || []).push(c); });
    for (const r of Object.keys(byRank)) {
      const cs = byRank[r];
      if (cs.length + jokers >= 3 && cs.some(c => all.has(c.id)) && setPlanLive(game, s.hand, Number(r), acc)) {
        cs.forEach(c => out.add(c.id));
      }
    }
  }
  if (contractHas(game, 'run')) {
    const suits = [...new Set(s.hand.filter(c => !c.joker).map(c => c.suit))];
    for (const suit of suits) {
      const cards = s.hand.filter(c => !c.joker && c.suit === suit);
      for (let lo = 1; lo <= 11; lo++) {
        const fit = cards.filter(c => asValues(c).some(o => o >= lo && o <= lo + 3));
        const distinct = new Set(fit.map(c => c.rank)).size;
        if (distinct + jokers >= 4 && distinct >= 2 && fit.some(c => all.has(c.id)) && runWindowLive(game, s.hand, suit, lo, acc)) {
          fit.forEach(c => out.add(c.id));
        }
      }
    }
  }
  // jokers marked as group material ride along with any live group
  if (out.size) s.hand.forEach(c => { if (c.joker && all.has(c.id)) out.add(c.id); });
  return out;
}
/* Round-end pressure, 0..1 (Fix 2): how urgently a bot should stop
   protecting speculative plans and shed points instead. Two public
   signals: the deck running down (it starts at ~63 after the deal;
   pressure ramps in from PRESSURE_DECK_START cards down to full at
   PRESSURE_DECK_END), and a DOWN opponent closing on out (a threat
   ladder by their hand size). The higher signal wins. */
const PRESSURE_DECK_START = 40;
const PRESSURE_DECK_END = 8;
const SHED_PRESSURE_W = 0.15; // extra shed pull per point of card value at full pressure
function threatPressure(handSize) {
  if (handSize <= 2) return 1;
  if (handSize === 3) return 0.85;
  if (handSize === 4) return 0.55;
  if (handSize === 5) return 0.3;
  return 0;
}
function botRoundPressure(game, seatIdx) {
  let p = 0;
  const deckLen = game.deck ? game.deck.length : 63;
  if (deckLen <= PRESSURE_DECK_START) {
    p = Math.max(p, Math.min(1, (PRESSURE_DECK_START - deckLen) / (PRESSURE_DECK_START - PRESSURE_DECK_END)));
  }
  for (let i = 0; i < game.seats.length; i++) {
    if (i === seatIdx) continue;
    const o = game.seats[i];
    if (o.down) p = Math.max(p, threatPressure(o.hand.length));
  }
  return p;
}
/* May this card legally be discarded right now? Exactly what doDiscard
   will accept: Shake-And-Bake — a card just picked up from the discard
   pile may not be re-discarded this turn unless the hand also holds its
   duplicate copy. A deck-drawn card is always discardable. */
function botDiscardLegal(game, s, card) {
  if (game.drawnFromPile && game.drawnId === card.id) {
    const dup = s.hand.some(c => c.id !== card.id && !c.joker && !card.joker && c.rank === card.rank && c.suit === card.suit)
      || (card.joker && s.hand.some(c => c.id !== card.id && c.joker));
    return dup;
  }
  return true;
}
/* Is a joker usable by this bot right now? ANY of: it belongs to a
   laydown the bot can make this turn; a legal pile play uses it (down
   bots); or it is within one card of completing a contract group in
   hand — cardsInAnyGroup marks a joker as group material when the
   naturals plus jokers can fill a set or a run window with it. A usable
   joker is never thrown away. */
function botJokerUsable(game, seatIdx, joker) {
  const s = game.seats[seatIdx];
  const grouping = chooseBotGrouping(game, seatIdx);
  if (grouping && grouping.some(g => g.cards.some(c => c.id === joker.id))) return true;
  if (s.down) return allPlaysFor(game, seatIdx).some(p => p.cardId === joker.id);
  return cardsInAnyGroup(s.hand, currentContract(game)).has(joker.id);
}
/* Is discarding `card` a DIRECT GIFT to opponent `oppIdx`? Judged purely
   against that opponent's own visible piles, with pilePlaysFor as the
   legality oracle: the card set-adds onto one of their sets (a rank
   match), extends one of their runs at either end (same suit, adjacent
   to the run), or replaces a movable joker inside one of their runs.
   A not-down opponent has no piles, so nothing is a gift to them. */
function botGiftTo(game, card, oppIdx) {
  const opp = game.seats[oppIdx];
  if (!opp || !opp.down || !opp.piles) return false;
  return opp.piles.some(p => pilePlaysFor(card, pileView(p)).length > 0);
}
function chooseBotDiscard(game, seatIdx) {
  const s = game.seats[seatIdx];
  const leftSeat = game.seats[(seatIdx + 1) % 4];
  const leftInterest = interestOf(game, (seatIdx + 1) % 4);
  const legal = s.hand.filter(c => botDiscardLegal(game, s, c));
  const jokers = legal.filter(c => c.joker);
  const nonJokers = legal.filter(c => !c.joker);
  /* JOKER DISCARD RULE — a joker is the most flexible card in the game
     and 50 points of insurance against being caught at round's end, so
     bots essentially NEVER discard one. Normal play chooses among the
     NON-JOKERS ONLY, with the scoring below, regardless of the joker's
     point value or how dead it looks. A joker leaves a bot's hand as a
     discard in exactly two situations:
       Exception A (forced): there is no legal non-joker discard — the
         joker is the only card in hand, or every non-joker is blocked
         by the no-re-discard rule for this turn's pile pickup.
       Exception B (desperation): ALL of these hold — the joker is
         unusable this turn (botJokerUsable is false); at least one
         opponent is down with 2 or fewer cards in hand, so the round
         can plausibly end before the bot's next turn; and EVERY legal
         non-joker discard is a direct gift (botGiftTo) to EVERY such
         threatening opponent. Then, and only then, shedding the 50
         points beats handing the round to the threat. */
  if (jokers.length && nonJokers.length) {
    const threats = game.seats.map((x, i) => i)
      .filter(i => i !== seatIdx && game.seats[i].down && game.seats[i].hand.length <= 2);
    if (threats.length && !botJokerUsable(game, seatIdx, jokers[0])
      && threats.every(t => nonJokers.every(c => botGiftTo(game, c, t)))) {
      return jokers[0];
    }
  }
  const pool = nonJokers.length ? nonJokers : legal;
  /* A DOWN bot follows its own discard policy (Fix 4, below): it can
     never lay down again, so plan protection is meaningless there. */
  if (s.down) return chooseDownBotDiscard(game, seatIdx, pool);
  const acc = accountedNaturals(game, s.hand);
  const pressure = botRoundPressure(game, seatIdx);
  const d = botDesperation(game, seatIdx);
  const specScale = (1 - pressure) * (1 - 0.5 * d); // speculative keeps fade as round-end pressure rises (Fix 2) — and as desperation rises: a bot well behind stops protecting plans that aren't working and sheds points instead (Kyle, 2026-12-20)
  const grouping = chooseBotGrouping(game, seatIdx);
  const groupingIds = new Set();
  if (grouping) grouping.forEach(g => g.cards.forEach(c => groupingIds.add(c.id)));
  const singleIds = liveSingleGroupIds(game, seatIdx, acc);
  /* Same-turn pair protection (Chelsey's catch, 2026-12-24): a card the
     bot just picked up off the pile was taken to build on, so its rank
     mates are protected for this discard — the bot never takes a 10♦
     and throws the 10♠ on the same turn. (The picked-up card itself is
     already locked in hand by Shake-And-Bake unless a duplicate is
     held; the protection covers that case too.) */
  let drawnMateRank = null;
  if (game.drawnFromPile && game.drawnId != null) {
    const dc = s.hand.find(c => c.id === game.drawnId);
    if (dc && !dc.joker) drawnMateRank = dc.rank;
  }
  let best = null, bestScore = 1e9;
  for (const card of pool) {
    let keep = 0;
    if (groupingIds.has(card.id)) keep += 6; // a full legal laydown: protected at every pressure
    else if (singleIds.has(card.id)) keep += 6 * specScale; // one group of a contract is still just a plan
    if (drawnMateRank != null && !card.joker && card.rank === drawnMateRank) keep += 6; // the mate of this turn's pile pickup (2026-12-24)
    if (card.joker) keep += 7;
    if (!card.joker && s.hand.some(c => c.id !== card.id && !c.joker && c.rank === card.rank)) {
      // pair keep — only while the set plan it feeds is still alive
      // (Fix 1); setPlanLive is also false in rounds whose contract has
      // no set, where a pair is not set material at all (Fix 1c)
      if (setPlanLive(game, s.hand, card.rank, acc)) keep += (3 + LEARN.pairKeepAdj) * specScale;
    }
    if (!card.joker) {
      const prox = s.hand.filter(c => c.id !== card.id && !c.joker && c.suit === card.suit && Math.abs(c.rank - card.rank) <= 2 && c.rank !== card.rank);
      // suit-proximity keep — only while a run window the pair of cards
      // feeds is still alive (Fix 1)
      if (prox.length && prox.some(pc => runPlanLiveForPair(game, s.hand, card, pc, acc))) {
        keep += (s.hand.length > 14 ? 1.2 : 2.5) * specScale;
      }
    }
    // gift risk: left player is most dangerous (unchanged by pressure —
    // a bot under pressure still prefers a safe shed over a gift)
    let gift = 0;
    if (!card.joker) {
      if (leftSeat.down) { const piles = boardPiles(game); if (piles.some(p => pilePlaysFor(card, pileView(p)).length)) gift += 4; }
      if (interestMatches(game, leftInterest, card)) gift += 3;
      // a smarter bot also minds the rest of the table (intelligence
      // pass, 2026-12-23): any other opponent whose tracked interest
      // matches could knock for this card — it costs them a penalty
      // card, so it weighs less than the left player's free take
      for (let oi = 0; oi < 4; oi++) {
        if (oi === seatIdx || oi === (seatIdx + 1) % 4) continue;
        if (interestMatches(game, interestOf(game, oi), card)) gift += 1.5;
      }
    }
    gift *= (1 - 0.5 * d); // desperation: a bot well behind stops playing scared of the left player
    const score = keep + gift - cardPoints(card) / 8 - cardPoints(card) * pressure * SHED_PRESSURE_W;
    if (score < bestScore) { bestScore = score; best = card; }
  }
  return best || pool[0] || s.hand[0];
}
/* DOWN-BOT DISCARD POLICY (Fix 4, user-specified): a down bot cannot
   lay down again, so pairs and group material are just points — ALL
   keep protection is off, and pile plays have already been taken this
   turn (botPilePlays runs first). Priority:
   (1) a card with a legal pile play on the current board is protected
       — it will be played next turn; shed one only when every legal
       discard is playable.
   (2) among non-playing cards, avoid a DIRECT GIFT to the next (left)
       player — the card plays onto the left player's own piles
       (botGiftTo) or matches their tracked interest — while a
       comparably priced safe card exists: within DOWN_GIFT_TOLERANCE
       points of the priciest gift (an Ace gift is worth avoiding
       unless the only safe sheds are small change).
   (3) otherwise shed STRICTLY by points descending (Ace 20, face 10,
       then numbers): the fastest cut to the score the bot eats if the
       round ends.
   Forced shed of a playable card (case 1 exhausted): gift risk first —
   a playable shed will likely be taken and played by an opponent, so
   give away the least — then points ASCENDING: the cheapest playable
   card is the smallest gift, and the bot keeps its bigger plays for
   its own piles next turn.
   The joker rules are NOT re-decided here: the caller has already
   applied them, so `pool` excludes jokers unless Exception A forced
   them in — in which case a joker is the only thing that can be shed
   and every branch below returns one. */
const DOWN_GIFT_TOLERANCE = 10;
function chooseDownBotDiscard(game, seatIdx, pool) {
  if (!pool.length) return null;
  const leftIdx = (seatIdx + 1) % 4;
  const leftInterest = interestOf(game, leftIdx);
  const piles = boardPiles(game);
  const playable = c => piles.some(p => pilePlaysFor(c, pileView(p)).length > 0);
  const directGift = c => !c.joker && (botGiftTo(game, c, leftIdx)
    || interestMatches(game, leftInterest, c));
  const byPointsDesc = (a, b) => cardPoints(b) - cardPoints(a);
  const nonPlaying = pool.filter(c => !playable(c));
  if (nonPlaying.length) {
    const gifts = nonPlaying.filter(directGift);
    if (!gifts.length) return nonPlaying.slice().sort(byPointsDesc)[0];
    const priciestGift = Math.max(...gifts.map(cardPoints));
    const safePriced = nonPlaying.filter(c => !directGift(c) && cardPoints(c) >= priciestGift - DOWN_GIFT_TOLERANCE);
    if (safePriced.length) return safePriced.sort(byPointsDesc)[0];
    return nonPlaying.slice().sort(byPointsDesc)[0];
  }
  // every legal discard is playable: shed the least damaging one
  return pool.slice().sort((a, b) => {
    const g = (directGift(a) ? 1 : 0) - (directGift(b) ? 1 : 0);
    if (g) return g;
    return cardPoints(a) - cardPoints(b);
  })[0];
}
function botTakeTurn(game, seatIdx) {
  if (game.paused) return; // a paused (solo) game never advances
  const s = game.seats[seatIdx];
  const step = () => { if (game.phase !== 'turn' || game.turn !== seatIdx) return; };
  if (game.stage === 'draw') {
    later(game, R(800, 1200), () => {
      step(); if (game.stage !== 'draw') return;
      if (!seatBotControlled(s)) return; // reclaimed mid-turn: the human drives from here
      if (game.flipAvailable) {
        applyDraw(game, seatIdx, assessClaim(game, seatIdx, game.flipAvailable, 'draw') ? 'flip' : 'deck');
        if (game.flipAvailable) { /* draw failed, force deck */ applyDraw(game, seatIdx, 'deck'); }
      } else if (!game.mustDeck && game.discardPile.length && game.liveDiscardId != null
        && game.discardPile[game.discardPile.length - 1].id === game.liveDiscardId
        && assessClaim(game, seatIdx, game.discardPile[game.discardPile.length - 1], 'draw')) {
        applyDraw(game, seatIdx, 'discard');
        if (game.stage === 'draw') applyDraw(game, seatIdx, 'deck'); // draw refused: fall back to the deck, never stall
      } else {
        applyDraw(game, seatIdx, 'deck');
      }
      broadcastRoom(game.room);
      botActPhase(game, seatIdx);
    });
  } else {
    botActPhase(game, seatIdx);
  }
}
function botActPhase(game, seatIdx) {
  const s = game.seats[seatIdx];
  later(game, R(1800, 3200), () => {
    if (game.phase !== 'turn' || game.turn !== seatIdx || game.stage !== 'act') return;
    if (!seatBotControlled(s)) return; // reclaimed: pending bot steps stop
    if (!s.down) {
      const grouping = chooseBotGrouping(game, seatIdx);
      if (grouping) {
        later(game, R(900, 1500), () => {
          if (game.phase !== 'turn' || game.turn !== seatIdx) return;
          if (!seatBotControlled(s)) return;
          applyLaydown(game, seatIdx, grouping.map(g => ({ type: g.type, cardIds: g.cards.map(c => c.id) })));
          broadcastRoom(game.room);
          botDiscardPhase(game, seatIdx);
        });
        return;
      }
      botDiscardPhase(game, seatIdx);
    } else {
      botPilePlays(game, seatIdx, 0);
    }
  });
}
function botPilePlays(game, seatIdx, done) {
  const s = game.seats[seatIdx];
  if (game.phase !== 'turn' || game.turn !== seatIdx) return;
  if (!seatBotControlled(s)) return; // reclaimed: pending bot steps stop
  const plays = rankBotPlays(game, seatIdx);
  if (!plays.length || done >= 3 || game.playsLeft <= 0) { botDiscardPhase(game, seatIdx); return; }
  later(game, R(1100, 1900), () => {
    if (game.phase !== 'turn' || game.turn !== seatIdx) return;
    if (!seatBotControlled(s)) return;
    const play = plays[0];
    if (play.kind === 'run-replace' && play.jokerNewAs == null) {
      // the server no longer auto-places a freed joker when two ends
      // are legal, so the bot names its choice explicitly — its
      // long-standing preference, the first legal end (the low end)
      play.jokerNewAs = play.jokerNewAsOptions[0];
    }
    applyPilePlay(game, seatIdx, play);
    broadcastRoom(game.room);
    if (game.phase === 'turn') botPilePlays(game, seatIdx, done + 1);
  });
}
function botDiscardPhase(game, seatIdx) {
  const s = game.seats[seatIdx];
  later(game, R(1400, 2400), () => {
    if (game.phase !== 'turn' || game.turn !== seatIdx || game.stage !== 'act') return;
    if (!seatBotControlled(s)) return; // reclaimed: the human discards (or not) himself
    const card = chooseBotDiscard(game, seatIdx);
    if (card) doDiscard(game, seatIdx, card.id);
    broadcastRoom(game.room);
  });
}

/* ---------------- Views & broadcast ---------------- */
function cardPub(c) { return c ? { id: c.id, rank: c.rank, suit: c.suit, joker: c.joker } : null; }
/* The name other players see for a seat: while a bot is substituting for
   a disconnected human (or the seat has been booted) the seat's name
   carries a " (Bot)" suffix. The stored screen name is never modified —
   the suffix exists only here, in the view layer, so every render site
   that goes through seatPub / viewFor picks it up consistently. */
function seatDisplayName(room, idx) {
  const s = room.seats[idx];
  if (!s) return '';
  return s.name + ((s.substituted || s.booted) ? ' (Bot)' : '');
}
function seatTag(room, idx) {
  const s = room.seats[idx];
  if (!s) return null;
  const dup = room.seats.some((x, i) => i !== idx && x && x.name === s.name);
  if (!dup) return null;
  if (s.acct) return '#' + s.acct.slice(0, 3);
  return '#BOT';
}
function seatPub(room, idx, reveal) {
  const s = room.seats[idx];
  if (!s) return { empty: true };
  const acct = s.acct ? store.accounts[s.acct] : null;
  return {
    empty: false, name: seatDisplayName(room, idx), tag: seatTag(room, idx), isBot: s.isBot,
    rank: acct ? acct.rank : null, connected: s.connected, quit: s.quit,
    substituted: !!s.substituted, booted: !!s.booted,
    count: s.hand ? s.hand.length : 0, down: !!s.down, ready: !!s.ready,
    total: s.total || 0, roundScores: s.roundScores || [],
    hand: reveal ? (s.hand || []).map(cardPub) : undefined,
  };
}
function viewFor(room, viewerIdx) {
  const v = { code: room.code, public: room.public, mode: room.mode, phase: room.phase, hostSeat: room.hostSeat, you: viewerIdx, inGame: false };
  v.lobbySeats = [0, 1, 2, 3].map(i => room.seats[i] ? seatPub(room, i, false) : { empty: true });
  const game = room.game;
  if (room.phase === 'game' && game) {
    v.inGame = true;
    const reveal = game.phase === 'roundEnd' || game.phase === 'gameEnd';
    v.game = {
      phase: game.phase, round: game.round, maxRound: game.mode === 'tutorial' ? 2 : 7,
      contract: CONTRACT_LABEL[game.round - 1], dealer: game.dealer, turn: game.turn, stage: game.stage,
      playsLeft: game.playsLeft, laidThisTurn: game.laidThisTurn, mustDeck: game.mustDeck, paused: !!game.paused,
      deckCount: game.deck.length,
      discardTop: cardPub(game.discardPile[game.discardPile.length - 1]),
      discardLive: !!game.discardPile.length && game.liveDiscardId != null && game.discardPile[game.discardPile.length - 1].id === game.liveDiscardId,
      lastDiscard: cardPub(game.lastDiscard),
      lastDiscardKind: game.lastDiscardKind || null,
      lastDiscardTaker: game.lastDiscardTaker != null && room.seats[game.lastDiscardTaker] ? seatDisplayName(room, game.lastDiscardTaker) : null,
      flipCard: game.phase === 'flip' ? cardPub(game.flipCard) : null,
      flipAvailable: game.flipAvailable ? cardPub(game.flipAvailable) : null,
      seats: [0, 1, 2, 3].map(i => seatPub(room, i, reveal)),
      piles: boardPiles(game).map(p => ({
        id: p.id, owner: p.owner, ownerName: room.seats[p.owner] ? seatDisplayName(room, p.owner) : '',
        type: p.type, rank: p.rank, suit: p.suit,
        entries: p.entries.map(e => ({ rank: e.card.rank, suit: e.card.suit, joker: e.card.joker, as: e.as, moves: e.moves, locked: e.moves >= 3 })),
      })),
      window: game.window ? {
        card: cardPub(game.window.card), discarder: game.window.discarder, nextSeat: game.window.nextSeat,
        knocks: [...game.window.knocks.keys()], endsAt: game.window.endsAt || 0,
      } : null,
      outSeat: game.outSeat, endReason: game.endReason || null, places: game.places || null,
      myHand: viewerIdx >= 0 && room.seats[viewerIdx] ? room.seats[viewerIdx].hand.map(cardPub) : [],
      myDown: viewerIdx >= 0 && room.seats[viewerIdx] ? !!room.seats[viewerIdx].down : false,
    };
  }
  return v;
}
function send(ws, obj) { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); } catch (e) { } }
/* Every 'authed' message carries inRoom: whether this account is currently
   seated in a room. The client reconciles against it after a reconnect —
   inRoom:false while the client still shows a room/game means that game
   died with a server restart (rooms live in memory) and its table is a
   zombie that must be taken down. A successful rejoin sends inRoom:true
   here, immediately followed by the restored state view. */
function authedMsg(acct, extra) {
  const out = Object.assign({ t: 'authed', token: acct.token, acct: publicStats(acct), inRoom: acctRoom.has(acct.username), saved: savedSummary(acct.username) }, extra || {});
  // a player booted for inactivity while disconnected gets the notice
  // exactly once, on their next sign-in
  if (acct.bootNotice) { out.bootNotice = true; acct.bootNotice = false; saveStore(); }
  return out;
}
/* Admin-only signal: is this account seated in a game that is actually in
   progress right now? A room sitting in the lobby does not count, and
   neither does a finished game. Exposes nothing about the room or game. */
function accountInGame(username) {
  const room = acctRoom.get(username);
  if (!room || room.phase !== 'game' || !room.game) return false;
  if (room.game.ended || room.game.phase === 'gameEnd') return false;
  return room.seats.some(s => s.acct === username);
}
function broadcastRoom(room) {
  room.seats.forEach((s, i) => { if (s && s.ws) send(s.ws, { t: 'state', view: viewFor(room, i) }); });
  if (room.spectators) room.spectators.forEach(ws => send(ws, { t: 'state', view: viewFor(room, -1) }));
}
function broadcastChat(room, seatIdx, text, quick) {
  const s = room.seats[seatIdx];
  const msg = { t: 'chat', seat: seatIdx, name: s ? s.name : '?', tag: seatTag(room, seatIdx), text, quick: !!quick, ts: Date.now() };
  room.chat.push(msg); if (room.chat.length > 60) room.chat.shift();
  room.seats.forEach(x => { if (x && x.ws) send(x.ws, msg); });
}

/* ---------------- Snapshots (tutorial undo) ---------------- */
function snapshotGame(game) {
  const snap = JSON.stringify({
    round: game.round, dealer: game.dealer, phase: game.phase, stage: game.stage, turn: game.turn,
    playsLeft: game.playsLeft, laidThisTurn: game.laidThisTurn, drawnId: game.drawnId, drawnFromPile: game.drawnFromPile, mustDeck: game.mustDeck,
    flipAvailable: game.flipAvailable, deck: game.deck, discardPile: game.discardPile, lastDiscard: game.lastDiscard, lastDiscardTaker: game.lastDiscardTaker, lastDiscardKind: game.lastDiscardKind, flipId: game.flipId, liveDiscardId: game.liveDiscardId,
    flipCard: game.flipCard, outSeat: game.outSeat, endReason: game.endReason, track: game.track,
    seats: game.seats.map(s => ({ hand: s.hand, down: s.down, piles: s.piles, ready: s.ready, total: s.total, roundScores: s.roundScores, jokersUsed: s.jokersUsed })),
  });
  game.snapshots.push(snap);
  if (game.snapshots.length > 40) game.snapshots.shift();
}
function restoreSnapshot(game) {
  const snap = game.snapshots.pop();
  if (!snap) return false;
  const d = JSON.parse(snap);
  clearGameTimers(game);
  Object.assign(game, { round: d.round, dealer: d.dealer, phase: d.phase, stage: d.stage, turn: d.turn, playsLeft: d.playsLeft, laidThisTurn: d.laidThisTurn, drawnId: d.drawnId, drawnFromPile: !!d.drawnFromPile, mustDeck: d.mustDeck, flipAvailable: d.flipAvailable, deck: d.deck, discardPile: d.discardPile, lastDiscard: d.lastDiscard, lastDiscardTaker: d.lastDiscardTaker != null ? d.lastDiscardTaker : null, lastDiscardKind: d.lastDiscardKind || null, flipId: d.flipId != null ? d.flipId : null, liveDiscardId: d.liveDiscardId != null ? d.liveDiscardId : null, flipCard: d.flipCard, outSeat: d.outSeat, endReason: d.endReason || null, track: d.track, window: null });
  d.seats.forEach((ss, i) => { const s = game.seats[i]; s.hand = ss.hand; s.down = ss.down; s.piles = ss.piles; s.ready = ss.ready; s.total = ss.total; s.roundScores = ss.roundScores; s.jokersUsed = ss.jokersUsed; });
  if (game.phase === 'turn' && seatBotControlled(game.seats[game.turn])) botTakeTurn(game, game.turn);
  if (game.phase === 'arrange') later(game, R(800, 1600), () => maybeFlip(game));
  broadcastRoom(game.room);
  return true;
}

/* ---------------- Saved games (single player SAVE & LEAVE) ----------------
   A solo player can bank a game in progress and walk away: the whole
   game state is serialized into the durable store (store.saves, keyed
   by username) and the live room is released with NO penalty. While a
   save exists the account cannot start or join any other game; RESUME
   rebuilds the game exactly and consumes the save; ABANDON deletes it
   and applies the standard −2 quit penalty exactly once. The save is
   pure JSON state (no timer handles, no functions), so it survives
   server restarts and deploys — only LIVE games die with a restart. */
const SAVE_BLOCK_MSG = 'You have a saved game waiting — resume it or abandon it before starting a new game.';
function hasSavedGame(acct) { return !!(acct && store.saves && store.saves[acct.username]); }
function savedSummary(username) {
  const sv = store.saves && store.saves[username];
  if (!sv) return null;
  return {
    round: sv.round, savedAt: sv.savedAt || 0,
    you: (sv.seats || []).findIndex(s => s.acct === username),
    seats: (sv.seats || []).map(s => ({ name: s.name, total: s.total || 0 })),
  };
}
function serializeGame(room) {
  const game = room.game;
  return {
    v: 1, savedAt: Date.now(),
    round: game.round, dealer: game.dealer, phase: game.phase, stage: game.stage, turn: game.turn,
    playsLeft: game.playsLeft, laidThisTurn: game.laidThisTurn,
    drawnId: game.drawnId, drawnFromPile: game.drawnFromPile, mustDeck: game.mustDeck,
    flipAvailable: game.flipAvailable, deck: game.deck, discardPile: game.discardPile,
    lastDiscard: game.lastDiscard, lastDiscardTaker: game.lastDiscardTaker, lastDiscardKind: game.lastDiscardKind,
    flipId: game.flipId, flipCard: game.flipCard, liveDiscardId: game.liveDiscardId,
    outSeat: game.outSeat, endReason: game.endReason || null, track: game.track,
    // a knock window is saved as its card + seats only: any knocks
    // already registered are dropped, and the window restarts fresh
    // (full 5s, bot decisions re-armed) when the game is resumed
    window: game.window ? { card: game.window.card, discarder: game.window.discarder, nextSeat: game.window.nextSeat } : null,
    seats: room.seats.map(s => ({
      acct: s.acct || null, name: s.name, isBot: !!s.isBot,
      hand: s.hand || [], down: !!s.down, piles: s.piles || [], ready: !!s.ready,
      total: s.total || 0, roundScores: s.roundScores || [], jokersUsed: s.jokersUsed || 0,
    })),
  };
}
function buildSavedRoom(save) {
  const room = makeRoom(null, false, 'single');
  // Canonical card objects: after a JSON round-trip the same card can be
  // referenced from several structures (deck, a hand, the discard pile,
  // the window, the readout). Rebuild ONE object per card id and share
  // it everywhere, exactly like the live game does.
  const canon = new Map();
  const cz = c => {
    if (!c) return null;
    if (!canon.has(c.id)) canon.set(c.id, { id: c.id, rank: c.rank, suit: c.suit, joker: !!c.joker });
    return canon.get(c.id);
  };
  const seatData = save.seats || [];
  seatData.forEach(sd => room.seats.push(makeSeat({ acct: sd.acct || null, name: sd.name, isBot: !!sd.isBot })));
  const game = newGame(room); // standard shape; also resets per-game seat fields, restored below
  seatData.forEach((sd, i) => {
    const seat = room.seats[i];
    seat.hand = (sd.hand || []).map(cz);
    seat.down = !!sd.down;
    seat.ready = !!sd.ready;
    seat.total = sd.total || 0;
    seat.roundScores = sd.roundScores || [];
    seat.jokersUsed = sd.jokersUsed || 0;
    seat.piles = (sd.piles || []).map(p => ({
      id: p.id, type: p.type, rank: p.rank, suit: p.suit,
      entries: (p.entries || []).map(e => ({ card: cz(e.card), as: e.as, moves: e.moves || 0 })),
    }));
  });
  // pile ids created after the resume must never collide with restored ones
  room.seats.forEach(s => (s.piles || []).forEach(p => { if (p.id >= pileSeq) pileSeq = p.id + 1; }));
  game.round = save.round; game.dealer = save.dealer; game.phase = save.phase; game.stage = save.stage;
  game.turn = save.turn; game.playsLeft = save.playsLeft; game.laidThisTurn = !!save.laidThisTurn;
  game.drawnId = save.drawnId != null ? save.drawnId : null;
  game.drawnFromPile = !!save.drawnFromPile; game.mustDeck = !!save.mustDeck;
  game.deck = (save.deck || []).map(cz);
  game.discardPile = (save.discardPile || []).map(cz);
  game.lastDiscard = cz(save.lastDiscard);
  game.lastDiscardTaker = save.lastDiscardTaker != null ? save.lastDiscardTaker : null;
  game.lastDiscardKind = save.lastDiscardKind || null;
  game.flipId = save.flipId != null ? save.flipId : null;
  game.flipCard = cz(save.flipCard);
  game.liveDiscardId = save.liveDiscardId != null ? save.liveDiscardId : null;
  game.flipAvailable = cz(save.flipAvailable);
  game.outSeat = save.outSeat != null ? save.outSeat : -1;
  game.endReason = save.endReason || null;
  game.track = save.track || { takes: {}, knockInterest: {}, discards: [] };
  game.window = save.window ? {
    card: cz(save.window.card), discarder: save.window.discarder, nextSeat: save.window.nextSeat,
    knocks: new Map(), resolved: false, endsAt: Date.now() + 5000,
  } : null;
  game.paused = false;
  room.phase = 'game';
  room.game = game;
  return room;
}

/* ---------------- Lobby helpers ---------------- */
/* A lobby room is reapable only when every human seat in it is
   disconnected (bots are always "connected" and never count). While at
   least one human is present — or any seat is still reserved for a
   human who might come back within the grace — the room lives. */
function lobbyAllHumansAway(room) {
  return room.phase === 'lobby' && room.seats.some(s => !s.isBot && s.acct) && !room.seats.some(s => !s.isBot && s.connected);
}
function refreshLobbyReap(room) {
  if (room.reapTimer) { clearTimeout(room.reapTimer); room.reapTimer = null; }
  if (!lobbyAllHumansAway(room)) return;
  room.reapTimer = setTimeout(() => {
    room.reapTimer = null;
    if (lobbyAllHumansAway(room) && rooms.get(room.code) === room) destroyRoom(room);
  }, LOBBY_REAP_MS);
  if (room.reapTimer.unref) room.reapTimer.unref();
}
function removeSeatFromLobby(room, idx) {
  const s = room.seats[idx];
  if (s && s.acct) acctRoom.delete(s.acct);
  room.seats.splice(idx, 1);
  if (room.hostSeat >= room.seats.length) room.hostSeat = 0;
  refreshLobbyReap(room);
}
function destroyRoom(room) {
  if (room.reapTimer) { clearTimeout(room.reapTimer); room.reapTimer = null; }
  if (room.game) clearGameTimers(room.game);
  room.seats.forEach(s => { clearAwayTimers(s); if (s && s.acct) acctRoom.delete(s.acct); });
  if (room.code) rooms.delete(room.code);
}
/* A paused one-human game whose player never returns would otherwise sit
   in its room forever — the account shows IN GAME for days (Kyle's
   report, 2026-12-16: Test / Winner / SpicyButtHole). Solo rooms are not
   in the rooms map at all, so the sweep walks acctRoom, the same
   registry accountInGame reads. A game paused with its only human
   disconnected past the reap window is destroyed: no penalty, no
   record — the same terms as a game interrupted by a server restart.
   SAVE & LEAVE is the durable way to keep a solo game; pause is only
   for stepping away. */
const GAME_REAP_MS = Math.max(0, Number(process.env.BERTHA_GAME_REAP_MS) || 24 * 60 * 60 * 1000);
const GAME_REAP_CHECK_MS = Math.max(1000, Number(process.env.BERTHA_GAME_REAP_CHECK_MS) || 10 * 60 * 1000);
function reapAbandonedGames() {
  const now = Date.now();
  [...new Set(acctRoom.values())].forEach(room => {
    if (room.phase !== 'game' || !room.game || room.game.ended || !room.game.paused) return;
    if (roomHumanCount(room) !== 1) return;
    const seat = room.seats.find(s => s && !s.isBot && s.acct);
    if (!seat || seat.connected) return;
    const since = room.game.pausedAt || room.createdAt;
    if (now - since > GAME_REAP_MS) destroyRoom(room);
  });
}
const gameReapTimer = setInterval(reapAbandonedGames, GAME_REAP_CHECK_MS);
if (gameReapTimer.unref) gameReapTimer.unref();
function fillBots(room) {
  const taken = room.seats.map(s => s.name);
  const need = 4 - room.seats.length;
  const names = pickBotNames(need, taken);
  for (let i = 0; i < need; i++) room.seats.push(makeSeat({ name: names[i], isBot: true }));
}
function joinRoomSeat(room, acct, ws) {
  let idx = room.seats.findIndex(s => s.acct === acct.username);
  if (idx >= 0 && !room.seats[idx].booted) {
    room.seats[idx].ws = ws; room.seats[idx].connected = true; room.seats[idx].disconnectedAt = 0;
    refreshLobbyReap(room); // a human is back: the room is no longer reapable
    return idx;
  }
  // a booted seat is gone for good: fall through to the lobby check,
  // which refuses mid-game, so the account lands back on the menu
  if (room.phase !== 'lobby' || room.seats.length >= 4) return -1;
  const seat = makeSeat({ acct: acct.username, name: acct.screenName });
  seat.ws = ws; seat.connected = true;
  room.seats.push(seat);
  idx = room.seats.length - 1;
  acctRoom.set(acct.username, room);
  return idx;
}

/* ---------------- HTTP ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }
  if (p === '/') p = '/index.html';
  if (p === '/privacy') p = '/privacy.html';
  const file = path.join(PUBLIC, p);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    const ext = path.extname(file);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (p === '/sw.js' || p === '/index.html' || p === '/privacy.html' || ext === '.webmanifest') headers['Cache-Control'] = 'no-cache';
    else headers['Cache-Control'] = 'public, max-age=86400';
    res.writeHead(200, headers);
    res.end(data);
  });
});

/* ---------------- WebSocket ---------------- */
const wss = new WebSocketServer({ server });
function cleanName(name) {
  return String(name || '').replace(/[<>&"]/g, '').trim().slice(0, 20) || 'Player';
}
wss.on('connection', ws => {
  const conn = { ws, acct: null, room: null, chatTimes: [], superseded: false };
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    try { handleMsg(conn, m); } catch (e) { console.error('msg error', e); send(ws, { t: 'error', msg: 'Something went wrong.' }); }
  });
  ws.on('close', () => onDisconnect(conn));
});
function onDisconnect(conn) {
  const room = conn.room;
  if (!room || !conn.acct) return;
  const idx = room.seats.findIndex(s => s.acct === conn.acct.username);
  if (idx < 0) return;
  const seat = room.seats[idx];
  if (seat.ws !== conn.ws) return;
  seat.ws = null;
  if (room.phase === 'lobby') {
    // LOBBY seats survive the socket: the seat stays reserved for its
    // account (marked disconnected), the account->room mapping persists,
    // and the room is only reaped after every human seat has been gone
    // for LOBBY_REAP_MS (see refreshLobbyReap). Explicit Leave/Quit goes
    // through leaveCurrentRoom and still frees the seat immediately.
    seat.connected = false;
    seat.disconnectedAt = Date.now();
    refreshLobbyReap(room);
    broadcastRoom(room);
    return;
  }
  seat.connected = false;
  const game = room.game;
  if (game && !game.ended) {
    if (roomHumanCount(room) === 1) {
      // solo (single player / tutorial / one-human room): freeze the whole
      // game until the player returns and taps continue — no bot covers
      // for him, not even on his own turn
      pauseGame(game);
      if (!game.pausedAt) game.pausedAt = Date.now(); // a save-restored game is already paused — stamp its clock too
    }
    // multiplayer: disconnection itself triggers nothing — the dropped
    // player simply cannot interact, so the idle clocks (armed at their
    // turn / at arrange) substitute and boot them in due course
  }
  broadcastRoom(room);
}
function leaveCurrentRoom(conn, opts = {}) {
  const room = conn.room;
  if (!room) return;
  const idx = room.seats.findIndex(s => s.acct === conn.acct.username);
  conn.room = null;
  if (idx < 0) return;
  const seat = room.seats[idx];
  if (room.phase === 'game' && room.game && !room.game.ended && !opts.silent) {
    // quit mid-game: penalty + bot takes over the seat with its hand/piles
    applyQuitPenalty(conn.acct.username);
    clearAwayTimers(seat);
    const bot = makeSeat({ name: pickBotNames(1, room.seats.map(s => s.name))[0] || 'Big Earl', isBot: true });
    bot.hand = seat.hand; bot.down = seat.down; bot.piles = seat.piles; bot.total = seat.total;
    bot.roundScores = seat.roundScores; bot.jokersUsed = seat.jokersUsed; bot.connected = true; bot.ready = true;
    room.seats[idx] = bot;
    acctRoom.delete(conn.acct.username);
    const game = room.game;
    if (game.phase === 'turn' && game.turn === idx) botTakeTurn(game, idx);
    if (game.phase === 'arrange') later(game, 600, () => maybeFlip(game));
    broadcastRoom(room);
    if (room.mode === 'single' || room.mode === 'tutorial') destroyRoom(room);
    return;
  }
  if (room.phase === 'lobby') {
    removeSeatFromLobby(room, idx);
    if (!room.seats.some(s => !s.isBot)) { destroyRoom(room); return; }
  } else {
    // silently leaving a game in progress (e.g. starting a different game
    // from a stale screen): the orphaned seat is bot-driven as before
    seat.ws = null; seat.connected = false; seat.substituted = true;
    acctRoom.delete(conn.acct.username);
  }
  broadcastRoom(room);
}

function handleMsg(conn, m) {
  const ws = conn.ws;
  if (m.t === 'createAccount') {
    const acct = createAccount(cleanName(m.name));
    conn.acct = acct;
    claimAccountConn(conn, acct);
    send(ws, authedMsg(acct));
    return;
  }
  if (m.t === 'auth') {
    const acct = accountByToken(m.token);
    if (!acct) { send(ws, { t: 'error', msg: 'Account not found on this device yet.' }); return; }
    conn.acct = acct;
    claimAccountConn(conn, acct); // B2: revokes any older live socket for this account
    send(ws, authedMsg(acct));
    // rejoin a room this account is seated in
    const room = acctRoom.get(acct.username);
    if (room) {
      const idx = room.seats.findIndex(s => s.acct === acct.username);
      if (idx >= 0 && !room.seats[idx].booted) {
        conn.room = room;
        room.seats[idx].ws = ws;
        const wasConnected = room.seats[idx].connected;
        room.seats[idx].connected = true;
        room.seats[idx].disconnectedAt = 0;
        refreshLobbyReap(room);
        // reconnecting alone does NOT reclaim a substituted seat — only
        // an interaction (or TAKE BACK CONTROL) does; see noteInteraction
        send(ws, { t: 'state', view: viewFor(room, idx) });
        if (room.phase === 'game' && room.game && !wasConnected) broadcastRoom(room);
      } else acctRoom.delete(acct.username); // includes booted seats: that game is gone for this account
    }
    return;
  }
  if (!conn.acct) { send(ws, { t: 'error', msg: 'Not signed in.' }); return; }
  const acct = conn.acct;
  // B2: a superseded connection (the account signed in elsewhere) is
  // dead — it controls nothing. A transfer claim is the one message
  // still allowed through: claiming an account re-claims the account
  // FOR this connection and revokes the other one instead.
  if (m.t !== 'transferClaim' && (conn.superseded || acctConn.get(acct.username) !== conn)) {
    send(ws, { t: 'error', msg: 'This session moved to another device — it no longer controls this account.' });
    return;
  }

  if (m.t === 'setName') {
    acct.screenName = cleanName(m.name);
    const room = conn.room;
    if (room) { const s = room.seats.find(x => x.acct === acct.username); if (s) s.name = acct.screenName; broadcastRoom(room); }
    saveStore();
    send(ws, authedMsg(acct));
    return;
  }
  if (m.t === 'records') { send(ws, { t: 'records', acct: publicStats(acct) }); return; }
  if (m.t === 'leaderboard') { send(ws, { t: 'leaderboard', rows: leaderboardRows() }); return; }
  if (m.t === 'resumeSaved') {
    const save = store.saves && store.saves[acct.username];
    if (!save) { send(ws, { t: 'error', msg: 'No saved game to resume.' }); return; }
    leaveCurrentRoom(conn, { silent: true });
    const room = buildSavedRoom(save);
    delete store.saves[acct.username]; // the save is consumed by resuming
    saveStore();
    const idx = room.seats.findIndex(s => s.acct === acct.username);
    if (idx < 0) { send(ws, { t: 'error', msg: 'That saved game is damaged and cannot be resumed.' }); return; }
    room.seats[idx].ws = ws;
    room.seats[idx].connected = true;
    room.hostSeat = idx;
    acctRoom.set(acct.username, room);
    conn.room = room;
    // Re-kick whatever phase was saved through the pause-resume
    // machinery: present the rebuilt game as paused and let resumeGame
    // restart the interrupted phase (arrange -> maybeFlip, flip ->
    // kickFlip, window -> kickWindow with the fresh window built above,
    // turn -> botTakeTurn if a bot is to move, roundEnd -> advanceRound).
    room.game.paused = true;
    resumeGame(room.game);
    send(ws, authedMsg(acct));
    return;
  }
  if (m.t === 'abandonSaved') {
    if (!hasSavedGame(acct)) { send(ws, { t: 'error', msg: 'No saved game to abandon.' }); return; }
    delete store.saves[acct.username];
    applyQuitPenalty(acct.username); // the standard −2, exactly once, floor 0 (also persists the store)
    send(ws, authedMsg(acct));
    return;
  }
  if (m.t === 'adminUsers') {
    // server-enforced: non-admin accounts are rejected here, not just in the UI.
    // Only username + screen name + rank are ever exposed — never tokens.
    if (!isAdmin(acct)) { send(ws, { t: 'error', msg: 'Admin only.' }); return; }
    const users = Object.values(store.accounts)
      .map(a => ({ username: a.username, screenName: a.screenName, rank: a.rank, inGame: accountInGame(a.username) }))
      .sort((a, b) => a.screenName.localeCompare(b.screenName));
    send(ws, { t: 'adminUsers', total: users.length, users, learning: learnSummary() });
    return;
  }
  if (m.t === 'adminLeaderboard') {
    // server-enforced admin gate, same as the users list: non-admin
    // accounts are refused here, not just in the UI.
    if (!isAdmin(acct)) { send(ws, { t: 'error', msg: 'Admin only.' }); return; }
    send(ws, { t: 'adminLeaderboard', rows: adminLeaderboardRows() });
    return;
  }
  if (m.t === 'adminSetRank') {
    // same server-side gate as the users list; rank is an integer 0..100
    if (!isAdmin(acct)) { send(ws, { t: 'error', msg: 'Admin only.' }); return; }
    const target = store.accounts[String(m.username || '')];
    const rank = Number(m.rank);
    if (!target || !Number.isInteger(rank) || rank < 0 || rank > 100) {
      send(ws, { t: 'error', msg: 'Rank must be a whole number from 0 to 100.' });
      return;
    }
    target.rank = rank;
    saveStore();
    const users = Object.values(store.accounts)
      .map(a => ({ username: a.username, screenName: a.screenName, rank: a.rank, inGame: accountInGame(a.username) }))
      .sort((a, b) => a.screenName.localeCompare(b.screenName));
    send(ws, { t: 'adminUsers', total: users.length, users, learning: learnSummary() });
    return;
  }
  if (m.t === 'adminDeleteUser') {
    // same server-side gate as the users list. Deleting removes the
    // account, its token, its records/rank, any saved game, and its
    // outstanding transfer codes — permanently. The admin can never
    // delete their own account. Room handling: in a live multiplayer
    // game with other humans, a bot inherits the seat (the mid-game
    // quit transformation, but no penalty — this is an admin action,
    // not a quit) so the game is never stranded; any other room the
    // account is sitting in (a lobby, a paused solo game) is torn down
    // with the account.
    if (!isAdmin(acct)) { send(ws, { t: 'error', msg: 'Admin only.' }); return; }
    const target = store.accounts[String(m.username || '')];
    if (!target) { send(ws, { t: 'error', msg: 'No such account.' }); return; }
    if (target.username === acct.username) { send(ws, { t: 'error', msg: 'You cannot delete your own admin account.' }); return; }
    const tRoom = acctRoom.get(target.username);
    if (tRoom) {
      const idx = tRoom.seats.findIndex(s => s.acct === target.username);
      if (idx >= 0 && tRoom.phase === 'game' && tRoom.game && !tRoom.game.ended && roomHumanCount(tRoom) > 1) {
        const seat = tRoom.seats[idx];
        clearAwayTimers(seat);
        const bot = makeSeat({ name: pickBotNames(1, tRoom.seats.map(s => s.name))[0] || 'Big Earl', isBot: true });
        bot.hand = seat.hand; bot.down = seat.down; bot.piles = seat.piles; bot.total = seat.total;
        bot.roundScores = seat.roundScores; bot.jokersUsed = seat.jokersUsed; bot.connected = true; bot.ready = true;
        tRoom.seats[idx] = bot;
        acctRoom.delete(target.username);
        if (tRoom.game.phase === 'turn' && tRoom.game.turn === idx) botTakeTurn(tRoom.game, idx);
        if (tRoom.game.phase === 'arrange') later(tRoom.game, 600, () => maybeFlip(tRoom.game));
        broadcastRoom(tRoom);
      } else if (tRoom.phase === 'lobby') {
        if (idx >= 0) removeSeatFromLobby(tRoom, idx);
        if (!tRoom.seats.some(s => !s.isBot)) destroyRoom(tRoom);
      } else {
        destroyRoom(tRoom);
      }
    }
    // a live connection on the doomed account gets a notice and is
    // closed; with the token gone, its next sign-in starts fresh.
    const live = acctConn.get(target.username);
    if (live && live.ws) {
      try { send(live.ws, { t: 'notice', msg: 'This account was deleted by the admin.' }); live.ws.close(); } catch (e) {}
    }
    acctConn.delete(target.username);
    if (target.token && store.tokens) delete store.tokens[target.token];
    delete store.accounts[target.username];
    delete store.saves[target.username];
    Object.keys(store.transferCodes || {}).forEach(code => {
      if (store.transferCodes[code].username === target.username) delete store.transferCodes[code];
    });
    saveStore();
    const users = Object.values(store.accounts)
      .map(a => ({ username: a.username, screenName: a.screenName, rank: a.rank, inGame: accountInGame(a.username) }))
      .sort((a, b) => a.screenName.localeCompare(b.screenName));
    send(ws, { t: 'adminUsers', total: users.length, users, learning: learnSummary() });
    return;
  }
  if (m.t === 'transferCreate') {
    const code = genUsername() + genUsername().slice(0, 2);
    store.transferCodes[code] = { username: acct.username, expires: Date.now() + 1000 * 60 * 60 * 24 };
    saveStore();
    send(ws, { t: 'transferCode', code });
    return;
  }
  if (m.t === 'transferClaim') {
    const rec = store.transferCodes[String(m.code || '').trim().toUpperCase()];
    if (!rec || rec.expires < Date.now()) { send(ws, { t: 'error', msg: 'That transfer code is invalid or expired.' }); return; }
    const target = store.accounts[rec.username];
    if (!target) { send(ws, { t: 'error', msg: 'Account for that code no longer exists.' }); return; }
    delete store.transferCodes[String(m.code).trim().toUpperCase()];
    saveStore();
    if (conn.acct && conn.acct.username !== target.username && acctConn.get(conn.acct.username) === conn) acctConn.delete(conn.acct.username);
    conn.acct = target;
    claimAccountConn(conn, target); // B2: the old device's live socket is revoked
    send(ws, authedMsg(target, { claimed: true }));
    return;
  }

  /* --- room entry points --- */
  // a banked saved game locks the account out of every other game until
  // it is resumed or abandoned
  if (['startSingle', 'startTutorial', 'createRoom', 'joinRoom', 'quickGame'].includes(m.t) && hasSavedGame(acct)) {
    send(ws, { t: 'error', msg: SAVE_BLOCK_MSG });
    return;
  }
  if (m.t === 'startSingle' || m.t === 'startTutorial') {
    leaveCurrentRoom(conn, { silent: true });
    const mode = m.t === 'startSingle' ? 'single' : 'tutorial';
    const room = makeRoom(null, false, mode);
    const seat = makeSeat({ acct: acct.username, name: acct.screenName });
    seat.ws = ws; seat.connected = true;
    room.seats.push(seat);
    room.hostSeat = 0;
    acctRoom.set(acct.username, room);
    conn.room = room;
    fillBots(room);
    startGame(room);
    return;
  }
  if (m.t === 'createRoom') {
    leaveCurrentRoom(conn, { silent: true });
    const room = makeRoom(genCode(), !!m.public, 'multi');
    rooms.set(room.code, room);
    const idx = joinRoomSeat(room, acct, ws);
    room.hostSeat = idx;
    conn.room = room;
    broadcastRoom(room);
    return;
  }
  if (m.t === 'joinRoom') {
    const code = String(m.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) { send(ws, { t: 'error', msg: 'Room not found. Check the code.' }); return; }
    leaveCurrentRoom(conn, { silent: true });
    const idx = joinRoomSeat(room, acct, ws);
    if (idx < 0) { send(ws, { t: 'error', msg: 'That room is full or already playing.' }); return; }
    conn.room = room;
    room.chat.slice(-20).forEach(c => send(ws, c));
    broadcastRoom(room);
    return;
  }
  if (m.t === 'quickGame') {
    leaveCurrentRoom(conn, { silent: true });
    let best = null;
    for (const room of rooms.values()) {
      if (room.public && room.phase === 'lobby' && room.seats.length < 4) {
        if (!best || room.seats.length > best.seats.length) best = room;
      }
    }
    if (!best) {
      best = makeRoom(genCode(), true, 'multi');
      rooms.set(best.code, best);
    }
    const idx = joinRoomSeat(best, acct, ws);
    best.hostSeat = best.seats.findIndex(s => !s.isBot && s.acct);
    if (best.seats[best.hostSeat] && best.seats[best.hostSeat].acct !== acct.username && best.seats.some(s => s.acct === acct.username)) {
      // keep existing host if there is one; host stays as first human
    }
    conn.room = best;
    broadcastRoom(best);
    // auto-start countdown when 4 humans are seated
    if (best.seats.filter(s => !s.isBot).length >= 4) {
      send(ws, { t: 'notice', msg: 'Full table! Starting in 5 seconds…' });
      setTimeout(() => { if (best.phase === 'lobby' && best.seats.length === 4) startGame(best); }, 5000);
    }
    return;
  }

  const room = conn.room;
  if (!room) { if (!['ping'].includes(m.t)) send(ws, { t: 'error', msg: 'You are not in a room.' }); return; }
  const myIdx = room.seats.findIndex(s => s.acct === acct.username);
  if (myIdx >= 0) noteInteraction(room, myIdx, m); // stamps lastInteract; reclaims a substituted seat before dispatch

  if (m.t === 'chat') {
    const now = Date.now();
    conn.chatTimes = conn.chatTimes.filter(x => now - x < 10000);
    if (conn.chatTimes.length >= 8) { send(ws, { t: 'error', msg: 'Easy there — chat is rate limited.' }); return; }
    conn.chatTimes.push(now);
    const text = String(m.text || '').replace(/[<>&]/g, '').trim().slice(0, 200);
    if (text && myIdx >= 0) broadcastChat(room, myIdx, text, !!m.quick);
    return;
  }
  if (m.t === 'leaveRoom') { leaveCurrentRoom(conn); send(ws, { t: 'leftRoom' }); return; }
  if (m.t === 'quit') { leaveCurrentRoom(conn); send(ws, { t: 'leftRoom', quit: true }); return; }

  /* --- lobby actions --- */
  if (room.phase === 'lobby') {
    if (myIdx < 0) return;
    if (m.t === 'lobby') {
      const isHost = myIdx === room.hostSeat;
      if (m.a === 'addBots' && isHost) { fillBots(room); broadcastRoom(room); }
      if (m.a === 'kick' && isHost && Number.isInteger(m.seat) && m.seat !== myIdx) {
        const s = room.seats[m.seat];
        if (s) { if (s.ws) send(s.ws, { t: 'leftRoom', kicked: true }); if (s.acct) acctRoom.delete(s.acct); room.seats.splice(m.seat, 1); refreshLobbyReap(room); broadcastRoom(room); }
      }
      if (m.a === 'start' && isHost && room.seats.length === 4) { startGame(room); }
    }
    return;
  }

  /* --- in-game actions --- */
  const game = room.game;
  if (!game || myIdx < 0) return;
  if (m.t === 'resume') { resumeGame(game); return; }
  if (m.t === 'takeback') { reclaimSeat(room, myIdx); return; }
  if (m.t === 'saveLeave') {
    // SAVE & LEAVE (single player only): bank the whole game in the
    // durable store and release the live room with NO penalty. The
    // account stays locked out of new games until it resumes or
    // abandons the save (see the entry-point guard and abandonSaved).
    if (room.mode !== 'single' || game.ended || game.phase === 'gameEnd') {
      send(ws, { t: 'error', msg: 'Saving is only available during a single-player game.' });
      return;
    }
    store.saves[acct.username] = JSON.parse(JSON.stringify(serializeGame(room)));
    saveStore();
    destroyRoom(room); // clears timers + the account->room mapping; no penalty, no record
    conn.room = null;
    send(ws, { t: 'leftRoom', saved: true });
    send(ws, authedMsg(acct));
    return;
  }
  if (game.paused) return; // frozen solid until the solo player taps continue
  const seat = room.seats[myIdx];
  // B2 (defense in depth): only the seat's CURRENT socket may act for
  // it — a connection that lost the seat to a re-auth elsewhere is
  // refused here even if it somehow still holds the room.
  if (seat.ws !== ws) { send(ws, { t: 'error', msg: 'This session moved to another device — it no longer controls this seat.' }); return; }
  if (seatBotControlled(seat) && seat.acct !== acct.username) return;
  if (seat.quit) return;
  if (seat.booted) return; // booted for inactivity: the seat belongs to the bot for the rest of the game
  const tutorialHuman = game.mode === 'tutorial';
  const guardSnapshot = () => { if (tutorialHuman && game.turn === myIdx) snapshotGame(game); };

  if (m.t === 'ready' && game.phase === 'arrange') {
    seat.ready = true;
    broadcastRoom(room);
    maybeFlip(game);
    return;
  }
  if (m.t === 'knock') {
    if (game.phase === 'flip') { flipKnock(game, myIdx); return; }
    if (game.phase === 'window') { if (registerKnock(game, myIdx)) broadcastRoom(room); return; }
    return;
  }
  if (m.t === 'mine') {
    if (game.phase === 'window' && game.window && game.window.nextSeat === myIdx) resolveMine(game, myIdx);
    return;
  }
  if (m.t === 'undo' && tutorialHuman) { restoreSnapshot(game); return; }
  if (m.t === 'next' && game.phase === 'roundEnd') {
    game.nextVotes = game.nextVotes || new Set();
    game.nextVotes.add(myIdx);
    const humans = room.seats.filter(s => !s.isBot && s.connected && !s.quit);
    if (humans.every(s => game.nextVotes.has(room.seats.indexOf(s)))) { game.nextVotes.clear(); advanceRound(game); }
    return;
  }
  if (m.t === 'rematch' && game.phase === 'gameEnd') {
    seat.rematch = true;
    const humans = room.seats.filter(s => !s.isBot);
    if (humans.every(s => s.rematch || s.quit || !s.connected)) {
      room.seats.forEach(s => { s.rematch = false; s.quit = false; s.connected = s.isBot ? true : s.connected; });
      startGame(room);
    } else broadcastRoom(room);
    return;
  }
  if (m.t === 'toLobby' && game.phase === 'gameEnd') {
    clearGameTimers(game);
    room.game = null; room.phase = 'lobby';
    room.seats.forEach(s => { s.hand = []; s.down = false; s.piles = []; s.total = 0; s.roundScores = []; s.rematch = false; });
    refreshLobbyReap(room); // back in the lobby: the away-grace applies again
    broadcastRoom(room);
    return;
  }
  if (m.t === 'act' && m.a === 'sort') {
    // rearranging your own hand is allowed at any time
    const order = Array.isArray(m.order) ? m.order : [];
    const byId = new Map(seat.hand.map(c => [c.id, c]));
    const sorted = order.map(id => byId.get(id)).filter(Boolean);
    if (sorted.length === seat.hand.length) { seat.hand = sorted; send(ws, { t: 'state', view: viewFor(room, myIdx) }); }
    return;
  }
  if (m.t !== 'act') return;
  if (game.turn !== myIdx || game.phase !== 'turn') return;
  guardSnapshot();
  if (m.a === 'draw') {
    if (applyDraw(game, myIdx, m.source)) broadcastRoom(room); else send(ws, { t: 'error', msg: 'That draw is not available.' });
    return;
  }
  if (m.a === 'laydown') {
    if (applyLaydown(game, myIdx, m.groups)) broadcastRoom(room); else send(ws, { t: 'error', msg: 'That grouping is not a legal laydown for this round.' });
    return;
  }
  if (m.a === 'playsFor') {
    const plays = allPlaysFor(game, myIdx).filter(p => p.cardId === m.cardId);
    send(ws, { t: 'plays', cardId: m.cardId, plays });
    return;
  }
  if (m.a === 'pilePlay') {
    if (applyPilePlay(game, myIdx, m.play || {})) broadcastRoom(room); else send(ws, { t: 'error', msg: 'That pile play is not legal.' });
    return;
  }
  if (m.a === 'pilePlays') {
    if (applyPilePlays(game, myIdx, m.plays)) broadcastRoom(room); else send(ws, { t: 'error', msg: 'Those pile plays do not work together — nothing was played.' });
    return;
  }
  if (m.a === 'discard') {
    if (doDiscard(game, myIdx, m.cardId)) broadcastRoom(room); else send(ws, { t: 'error', msg: 'You cannot discard that card right now.' });
    return;
  }
}

loadLearn(); // bot learning: restore the collective state before serving
monthlyBackfillOnce(); // one-time: seed December 2026's monthly tallies from lifetime records (v39 migration)
monthlyResetIfDue(); // monthly leaderboard: catch a month boundary crossed while the server was down
const lbTimer = setInterval(monthlyResetIfDue, 10 * 60 * 1000); // check for the 1st-of-month midnight rollover
if (lbTimer.unref) lbTimer.unref();
server.listen(PORT, () => console.log('Big Bertha listening on ' + PORT + ' (data: ' + DATA_DIR + ')'));
