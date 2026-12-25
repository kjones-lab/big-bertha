#!/usr/bin/env node
/* Privacy policy build checks:
   - GET /privacy on a real spawned server returns 200 text/html with the
     full policy: anonymous accounts, what is stored, no-sale, local
     storage, the clearly separated iOS/AdMob section, children, deletion,
     and the literal CONTACT_EMAIL placeholder.
   - The server maps /privacy -> /privacy.html (source assertion) and the
     page is served no-cache like index.html.
   - The main menu carries a subtle "Privacy Policy" link to /privacy.
   - Version pins for this build: client marker + SW cache.
   Run: node scripts/test-privacy.js  (exit 1 on any failure) */
'use strict';
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const privacy = fs.readFileSync(path.join(ROOT, 'public', 'privacy.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' — ' + name + (extra ? '  [' + extra + ']' : ''));
  if (!cond) failures++;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

function get(port, p) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: p }, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => { req.destroy(new Error('timeout')); });
  });
}

/* ============ source assertions ============ */
check('server maps /privacy to privacy.html', serverSrc.includes("if (p === '/privacy') p = '/privacy.html';"));
check('privacy.html is served no-cache', serverSrc.includes("p === '/privacy.html'"));
check('menu has a Privacy Policy link to /privacy', html.includes('<a href="/privacy"') && html.includes('>Privacy Policy</a>'));
{
  const linkAt = html.indexOf('<a href="/privacy"');
  const menuAt = html.indexOf('id="scr-menu"');
  const setupAt = html.indexOf('id="scr-setup"');
  check('privacy link lives inside the main menu screen', menuAt >= 0 && linkAt > menuAt && linkAt < setupAt);
}
check('client marker bumped for this build', html.includes('bertha-client: select-laydown-v37-laydownfirst'));
check('service-worker cache bumped to bertha-shell-v38', sw.includes("const CACHE = 'bertha-shell-v38';"));

/* ============ policy content (file) ============ */
const mustSay = [
  ['effective date present', 'Effective date: December 12, 2026'],
  ['accounts are anonymous', 'Accounts are anonymous'],
  ['screen name is player-chosen', 'screen name'],
  ['username is generated', 'username'],
  ['no email collected', 'email address'],
  ['no password collected', 'password'],
  ['transfer code explained', 'transfer code'],
  ['records stored', 'game records and statistics'],
  ['rank stored', 'rank'],
  ['saved games stored', 'saved games'],
  ['chat messages covered', 'chat messages'],
  ['hosted on Render', 'hosted on Render'],
  ['never sell', 'We never sell your data'],
  ['no analytics/tracking in web version', 'no third-party analytics'],
  ['local storage section', 'local storage'],
  ['sound preference example', 'sounds are on or off'],
  ['session continuity', 'session continuity'],
  ['iOS section present', 'Mobile apps (iOS)'],
  ['AdMob named', 'Google AdMob'],
  ['advertising identifier covered', 'advertising identifier'],
  ['Remove Ads purchase named', 'Remove Ads'],
  ['Apple processes the purchase', 'processed entirely by Apple'],
  ['no card details to developer', 'never receives or has access to your payment card details'],
  ['ad tracking controls pointed to iOS settings', 'limit ad tracking'],
  ['children section', 'Children'],
  ['general-audience', 'general-audience'],
  ['deletion section', 'Data retention and deletion'],
  ['deletion removes records/saves', 'its records, rank, and saved games are removed'],
  ['contact placeholder literal', 'Questions: contact the developer at CONTACT_EMAIL'],
  ['back link to the game', 'href="/"'],
];
for (const [name, needle] of mustSay) check('policy says: ' + name, privacy.includes(needle));

/* ============ live HTTP ============ */
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bertha-privacy-'));
  const port = 18931;
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, BERTHA_FAST: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  try {
    const deadline = Date.now() + 10000;
    for (;;) {
      if (log.includes('listening')) break;
      if (Date.now() > deadline) throw new Error('server did not start: ' + log.slice(-300));
      await sleep(100);
    }
    const priv = await get(port, '/privacy');
    check('GET /privacy returns 200', priv.status === 200, 'status=' + priv.status);
    check('GET /privacy is text/html', String(priv.headers['content-type'] || '').includes('text/html'));
    check('GET /privacy serves the policy body', priv.body.includes('PRIVACY POLICY') && priv.body.includes('CONTACT_EMAIL') && priv.body.includes('Google AdMob'));
    check('GET /privacy is no-cache', String(priv.headers['cache-control'] || '').includes('no-cache'));
    const direct = await get(port, '/privacy.html');
    check('GET /privacy.html also returns 200', direct.status === 200 && direct.body === priv.body);
    const home = await get(port, '/');
    check('GET / returns 200 with the menu privacy link', home.status === 200 && home.body.includes('<a href="/privacy"') && home.body.includes('select-laydown-v37-laydownfirst'));
    const health = await get(port, '/healthz');
    check('GET /healthz ok', health.status === 200 && health.body === 'ok');
  } catch (e) {
    check('live HTTP block completed', false, e.message);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failures === 0 ? '\nALL PRIVACY CHECKS PASSED' : '\n' + failures + ' PRIVACY CHECK(S) FAILED');
  process.exit(failures ? 1 : 0);
})();
