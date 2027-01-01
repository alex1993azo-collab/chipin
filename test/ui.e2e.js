'use strict';

/**
 * Local browser end-to-end check for ChipIn (Playwright + headless Chromium).
 * Boots the real server on a throwaway data dir, drives the full UI flow on
 * desktop and mobile, checks for console/page errors and saves screenshots.
 *
 * Run:  PLAYWRIGHT_BROWSERS_PATH=/workspace/.tools/pw-browsers node test/ui.e2e.js
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

function loadPlaywright() {
  const candidates = [
    'playwright',
    path.resolve(__dirname, '../../../../.tools/pw/node_modules/playwright'),
  ];
  for (const c of candidates) {
    try { return require(c); } catch (_) { /* try next */ }
  }
  throw new Error('Playwright not found');
}

const { chromium } = loadPlaywright();

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(ROOT, 'screenshots');
const PORT = 4173;
const BASE = `http://127.0.0.1:${PORT}`;

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: Boolean(ok), extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
}

function waitForHealth(timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(`${BASE}/api/health`);
        if (res.ok) return resolve();
      } catch (_) { /* not up yet */ }
      if (Date.now() - start > timeoutMs) return reject(new Error('server did not start'));
      setTimeout(tick, 150);
    };
    tick();
  });
}

function attachLogs(page, bucket) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') bucket.push('console.error: ' + msg.text());
  });
  page.on('pageerror', (err) => bucket.push('pageerror: ' + err.message));
  page.on('requestfailed', (req) => {
    bucket.push('requestfailed: ' + req.url() + ' ' + (req.failure() ? req.failure().errorText : ''));
  });
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chipin-e2e-'));
  const server = spawn(process.execPath, [path.join(ROOT, 'src/server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, VIBED_API_KEY: '', VIBED_WEBHOOK_SECRET: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d.toString(); });
  server.stderr.on('data', (d) => { serverLog += d.toString(); });

  let browser;
  try {
    await waitForHealth();

    browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--force-color-profile=srgb'] });

    /* ---------------- desktop ---------------- */
    const desktopLogs = [];
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      deviceScaleFactor: 1,
      locale: 'en-US',
    });
    const page = await ctx.newPage();
    attachLogs(page, desktopLogs);

    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready).catch(() => {});
    await page.waitForSelector('.split-card');
    const homeCards = await page.locator('.split-card').count();
    check('home renders 3 seeded splits', homeCards === 3, `cards=${homeCards}`);

    const homeBadge = (await page.locator('#mode-badge').innerText()).trim();
    check('mode badge is honest', /Sandbox Demo Mode — no real funds/.test(homeBadge), homeBadge);

    const statSeats = (await page.locator('#stat-seats').innerText()).trim();
    check('home stats show seats paid', statSeats === '7 / 14', `stat=${statSeats}`);

    const feedEvents = await page.locator('#home-feed .event').count();
    check('home signed feed has seeded events', feedEvents >= 8, `events=${feedEvents}`);
    const verifiedCount = await page.locator('#home-feed .verified-badge:not(.verified-api)').count();
    check('seeded events show HMAC verified badges', verifiedCount === feedEvents, `${verifiedCount}/${feedEvents}`);

    await page.screenshot({ path: path.join(SHOTS, 'desktop-home.png'), fullPage: true });

    // open the create dialog and screenshot it
    await page.click('.hero-cta [data-open-create]');
    await page.waitForSelector('#create-dialog[open]');
    await page.fill('#f-title', 'Canva Pro');
    await page.fill('#f-total', '12.99');
    await page.fill('#f-seats', '3');
    await page.fill('#f-date', '2027-02-10');
    const previewText = (await page.locator('#share-preview').innerText()).trim();
    check('dialog previews the per-seat share', /3 seats · about \$4\.33 each/.test(previewText), previewText);
    await page.screenshot({ path: path.join(SHOTS, 'desktop-create-dialog.png') });

    await page.click('#create-submit');
    await page.waitForURL(/\/split\/spl_[a-f0-9]{8}/, { timeout: 10000 });
    await page.waitForSelector('#split-hero h1');
    const splitTitle = (await page.locator('#split-hero h1').innerText()).trim();
    check('new split page opens', splitTitle === 'Canva Pro', `title=${splitTitle}`);

    const seatCount = await page.locator('#seats-panel .seat').count();
    check('new split has 3 seats', seatCount === 3, `seats=${seatCount}`);
    check('card panel is locked before funding', (await page.locator('#card-panel.is-locked').count()) === 1);

    // pay seat 1 & 2
    for (let i = 0; i < 2; i += 1) {
      await page.locator('#seats-panel .seat.is-open .btn-primary').first().click();
      await page.waitForFunction((n) => document.querySelectorAll('#seats-panel .seat.is-paid').length >= n, i + 1, { timeout: 8000 });
    }
    check('two seats paid, no card yet', (await page.locator('#card-panel.is-locked').count()) === 1);
    const paidSoFar = await page.locator('#seats-panel .seat.is-paid').count();
    check('paid seats show as paid', paidSoFar === 2, `paid=${paidSoFar}`);

    // pay the last seat → triggers card issue + top-up
    await page.locator('#seats-panel .seat.is-open .btn-primary').first().click();
    await page.waitForSelector('#card-panel .vcard', { timeout: 10000 });
    const balance = (await page.locator('#card-panel .balance').innerText()).trim();
    check('card is topped up with the exact bill', balance === '$12.99', `balance=${balance}`);
    const cardIdText = (await page.locator('#card-panel .card-id').innerText()).trim();
    check('card has a pp_test_ demo id', /pp_test_[a-f0-9]+/.test(cardIdText), cardIdText);
    const maskedNumber = (await page.locator('#card-panel .vcard-num').innerText()).trim();
    check('card number is masked by default', /•••• •••• •••• 4242/.test(maskedNumber), maskedNumber);

    const ledgerBefore = await page.locator('#ledger-feed .event').count();
    check('ledger has payment/card/topup events', ledgerBefore >= 5, `events=${ledgerBefore}`);
    const ledgerTypes = await page.locator('#ledger-feed .event-type').allInnerTexts();
    for (const type of ['payment.completed', 'card.issued', 'topup.completed']) {
      check(`ledger contains ${type}`, ledgerTypes.includes(type));
    }

    // reveal card details
    await page.click('#card-panel .balance-row .btn-ghost');
    const revealedNumber = (await page.locator('#card-panel .vcard-num').innerText()).trim();
    check('reveal shows demo card number', revealedNumber === '4242 4242 4242 4242', revealedNumber);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SHOTS, 'desktop-split-funded.png'), fullPage: true });

    // expand the first ledger payload
    await page.locator('#ledger-feed .event-expand').first().click();
    await page.waitForSelector('#ledger-feed .event-payload:not([hidden])');
    const payloadText = await page.locator('#ledger-feed .event-payload:not([hidden])').first().innerText();
    check('event payload expands as JSON', payloadText.includes('"type"') && payloadText.includes('"signature"') === false, payloadText.slice(0, 60).replace(/\n/g, ' '));
    await page.locator('#ledger-feed .event-expand').first().click();

    // freeze → renewal blocked → unfreeze → renewal succeeds
    await page.locator('#card-panel .card-actions .btn-ghost').click();
    await page.waitForSelector('#card-panel .vcard.is-frozen', { timeout: 8000 });
    check('freeze shows FROZEN overlay', (await page.locator('#card-panel .vcard-frozen').count()) === 1);
    const freezeDisabled = await page.locator('#card-panel .card-actions .btn-primary').isDisabled();
    check('renewal charge is disabled while frozen', freezeDisabled);

    await page.locator('#card-panel .card-actions .btn-ghost').click();
    await page.waitForFunction(() => !document.querySelector('#card-panel .vcard.is-frozen'), null, { timeout: 8000 });

    await page.locator('#card-panel .card-actions .btn-primary').click();
    await page.waitForFunction(() => /Renewal paid by card/.test(document.querySelector('#card-panel .card-actions .btn-primary').textContent), null, { timeout: 8000 });
    const balanceAfter = (await page.locator('#card-panel .balance').innerText()).trim();
    check('renewal charge empties the card', balanceAfter === '$0.00', `balance=${balanceAfter}`);
    const noteText = (await page.locator('#card-panel .card-note').innerText()).trim();
    check('renewal note names the merchant', /CANVA PRO charged \$12\.99/.test(noteText), noteText);
    const ledgerTypes2 = await page.locator('#ledger-feed .event-type').allInnerTexts();
    for (const type of ['card.frozen', 'card.unfrozen', 'card.transaction']) {
      check(`ledger contains ${type}`, ledgerTypes2.includes(type));
    }
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SHOTS, 'desktop-split-renewal.png'), fullPage: true });

    // share copy
    await page.locator('#share-panel .copy-row .btn-ghost').click();
    await page.waitForTimeout(250);
    const toastText = (await page.locator('#toast').innerText()).trim();
    check('copy join link gives toast feedback', /copied/i.test(toastText), toastText);

    // back home: stats + feed updated
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.waitForSelector('.split-card');
    const cardsAfter = await page.locator('.split-card').count();
    check('home shows the new split', cardsAfter === 4, `cards=${cardsAfter}`);
    const statUsdc = (await page.locator('#stat-usdc').innerText()).trim();
    check('USDC collected grew', statUsdc === '$124.33', `stat=${statUsdc}`);
    const homeTypes = await page.locator('#home-feed .event-type').allInnerTexts();
    check('home feed shows the renewal transaction', homeTypes.includes('card.transaction'));

    const errorsBeforeMissingSplit = desktopLogs.filter((l) => !l.startsWith('requestfailed')).length;

    // missing split
    await page.goto(`${BASE}/split/does-not-exist`, { waitUntil: 'networkidle' });
    await page.waitForSelector('#not-found:not([hidden])');
    check('missing split shows not-found panel', (await page.locator('#not-found').isVisible()));

    // console errors: none during the whole flow except the expected 404 API call on the missing-split page
    const consoleErrors = desktopLogs.filter((l) => !l.startsWith('requestfailed'));
    const unexpected = consoleErrors.slice(0, errorsBeforeMissingSplit);
    check('desktop: no console/page errors during the flow', unexpected.length === 0, unexpected.join(' | '));
    const onlyExpected404 = consoleErrors.slice(errorsBeforeMissingSplit).every((l) => /404/.test(l));
    check('missing split only logs the expected 404 fetch', onlyExpected404, consoleErrors.slice(errorsBeforeMissingSplit).join(' | '));
    const failedReq = desktopLogs.filter((l) => l.startsWith('requestfailed'));
    if (failedReq.length) console.log('NOTE failed requests:', failedReq.join(' | '));

    /* ---------------- mobile ---------------- */
    const mobileLogs = [];
    const mctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'en-US',
    });
    const mpage = await mctx.newPage();
    attachLogs(mpage, mobileLogs);

    await mpage.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await mpage.evaluate(() => document.fonts.ready).catch(() => {});
    await mpage.waitForSelector('.split-card');
    const homeMetrics = await mpage.evaluate(() => ({ innerW: window.innerWidth, overflow: document.documentElement.scrollWidth - window.innerWidth }));
    check('mobile home layout viewport is truly 390px', homeMetrics.innerW <= 400, `innerW=${homeMetrics.innerW}`);
    check('mobile home has no horizontal overflow', homeMetrics.overflow <= 1, `overflow=${homeMetrics.overflow}px`);
    const mobileBadgeVisible = await mpage.locator('.hero-mode-badge').isVisible();
    check('mobile shows the demo badge in the hero', mobileBadgeVisible);
    await mpage.screenshot({ path: path.join(SHOTS, 'mobile-home.png'), fullPage: true });

    await mpage.goto(`${BASE}/split/chatgpt-team`, { waitUntil: 'networkidle' });
    await mpage.waitForSelector('#card-panel .vcard');
    const splitMetrics = await mpage.evaluate(() => ({ innerW: window.innerWidth, overflow: document.documentElement.scrollWidth - window.innerWidth }));
    check('mobile split layout viewport is truly 390px', splitMetrics.innerW <= 400, `innerW=${splitMetrics.innerW}`);
    check('mobile split page has no horizontal overflow', splitMetrics.overflow <= 1, `overflow=${splitMetrics.overflow}px`);
    const mBalance = (await mpage.locator('#card-panel .balance').innerText()).trim();
    check('mobile card panel shows seeded balance', mBalance === '$100.00', `balance=${mBalance}`);
    await mpage.screenshot({ path: path.join(SHOTS, 'mobile-split.png'), fullPage: true });

    // mobile payment flow on seeded Netflix split (2 seats left)
    await mpage.goto(`${BASE}/split/netflix-premium`, { waitUntil: 'networkidle' });
    await mpage.waitForSelector('#seats-panel .seat.is-open');
    const netflixMetrics = await mpage.evaluate(() => ({ innerW: window.innerWidth, overflow: document.documentElement.scrollWidth - window.innerWidth }));
    check('mobile open-seat split has no horizontal overflow', netflixMetrics.innerW <= 400 && netflixMetrics.overflow <= 1, `innerW=${netflixMetrics.innerW} overflow=${netflixMetrics.overflow}`);
    await mpage.locator('#seats-panel .seat.is-open .btn-primary').first().tap();
    await mpage.waitForFunction(() => document.querySelectorAll('#seats-panel .seat.is-paid').length >= 3, null, { timeout: 8000 });
    check('mobile tap pays a seat', true);

    check('mobile: no console/page errors', mobileLogs.filter((l) => !l.startsWith('requestfailed')).length === 0, mobileLogs.filter((l) => !l.startsWith('requestfailed')).join(' | '));

    await ctx.close();
    await mctx.close();
  } catch (err) {
    check('e2e run completed without exception', false, err.stack || String(err));
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill('SIGTERM');
    if (results.some((r) => !r.ok)) console.log('--- server log ---\n' + serverLog.slice(-2000));
  }

  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(__dirname, 'ui-results.json'), JSON.stringify({ ranAt: new Date().toISOString(), total: results.length, failed: failed.length, results }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
