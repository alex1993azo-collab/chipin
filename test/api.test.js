'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createChipInServer } = require('../src/app');
const { signPayload } = require('../src/signature');

const SECRET = 'test_webhook_secret_1234567890';

async function startApp({ seed = true, apiKey = '', dataDir } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'chipin-test-'));
  const chipin = createChipInServer({ dataDir: dir, apiKey, webhookSecret: SECRET, seed });
  const server = await new Promise((resolve) => {
    const s = chipin.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  await chipin.ready(base);
  return {
    chipin,
    server,
    base,
    dataDir: dir,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function json(base, method, urlPath, body, headers = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('ChipIn API — end to end', async (t) => {
  const app = await startApp();
  const { base } = app;
  let dataDir = app.dataDir;

  try {
    await t.test('health + seeded state', async () => {
      const health = await json(base, 'GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.ok, true);
      assert.equal(health.data.mode.id, 'demo');
      assert.match(health.data.mode.badge, /Sandbox Demo Mode — no real funds/);

      const state = await json(base, 'GET', '/api/state');
      assert.equal(state.status, 200);
      assert.equal(state.data.splits.length, 3);

      const byId = Object.fromEntries(state.data.splits.map((s) => [s.id, s]));
      assert.equal(byId['netflix-premium'].paidSeats, 2);
      assert.equal(byId['netflix-premium'].card, null);
      assert.equal(byId['netflix-premium'].totalCents, 1599);
      assert.equal(byId['netflix-premium'].seats, 4);

      assert.equal(byId['chatgpt-team'].paidSeats, 4);
      assert.ok(byId['chatgpt-team'].card, 'seeded fully-paid split has a card');
      assert.match(byId['chatgpt-team'].card.balanceCents === 10000 ? 'ok' : 'no', /ok/);
      assert.equal(byId['chatgpt-team'].renewalPaid, false);

      assert.equal(byId['spotify-family'].paidSeats, 1);

      assert.equal(state.data.stats.splits, 3);
      assert.equal(state.data.stats.cardsIssued, 1);
      assert.ok(state.data.events.length > 0);
      for (const ev of state.data.events) {
        assert.equal(ev.verified, true);
        assert.ok(ev.signature, 'every seeded event carries a signature');
        assert.equal(signPayload(ev.payload, SECRET), ev.signature, 'signature matches HMAC of stored raw body');
      }
      const types = new Set(state.data.events.map((e) => e.type));
      assert.ok(types.has('payment.completed'));
      assert.ok(types.has('card.issued'));
      assert.ok(types.has('topup.completed'));
    });

    await t.test('pages and 404s', async () => {
      const home = await fetch(`${base}/`);
      assert.equal(home.status, 200);
      const homeHtml = await home.text();
      assert.match(homeHtml, /ChipIn/);
      assert.match(homeHtml, /Sandbox Demo Mode/);

      const splitPage = await fetch(`${base}/split/netflix-premium`);
      assert.equal(splitPage.status, 200);
      assert.match(await splitPage.text(), /split\.js/);

      const missingSplitPage = await fetch(`${base}/split/does-not-exist`);
      assert.equal(missingSplitPage.status, 200);

      const missingApi = await json(base, 'GET', '/api/splits/does-not-exist');
      assert.equal(missingApi.status, 404);
      assert.equal(missingApi.data.error, 'SPLIT_NOT_FOUND');

      const missingPage = await fetch(`${base}/nope-nope`);
      assert.equal(missingPage.status, 404);
      const missingApiRoute = await json(base, 'GET', '/api/whatever');
      assert.equal(missingApiRoute.status, 404);
    });

    await t.test('input validation on create', async () => {
      const badTitle = await json(base, 'POST', '/api/splits', { title: 'x', totalUsd: '10', seats: 2, renewalDate: '2027-02-01' });
      assert.equal(badTitle.status, 400);
      assert.equal(badTitle.data.error, 'INVALID_TITLE');

      const badTotal = await json(base, 'POST', '/api/splits', { title: 'YouTube Premium', totalUsd: '12.345', seats: 2, renewalDate: '2027-02-01' });
      assert.equal(badTotal.status, 400);
      assert.equal(badTotal.data.error, 'INVALID_TOTAL');

      const badSeats = await json(base, 'POST', '/api/splits', { title: 'YouTube Premium', totalUsd: '12.00', seats: 1, renewalDate: '2027-02-01' });
      assert.equal(badSeats.status, 400);
      assert.equal(badSeats.data.error, 'INVALID_SEATS');

      const badDate = await json(base, 'POST', '/api/splits', { title: 'YouTube Premium', totalUsd: '12.00', seats: 2, renewalDate: '2027-02-31' });
      assert.equal(badDate.status, 400);
      assert.equal(badDate.data.error, 'INVALID_RENEWAL_DATE');
    });

    let created;
    await t.test('create a split with exact cent shares', async () => {
      const res = await json(base, 'POST', '/api/splits', { title: 'YouTube Premium', totalUsd: '15.99', seats: 4, renewalDate: '2027-02-01' });
      assert.equal(res.status, 201);
      created = res.data.split;
      assert.match(created.id, /^spl_[a-f0-9]{8}$/);
      assert.equal(created.totalCents, 1599);
      assert.deepEqual(created.shares, [400, 400, 400, 399]);
      assert.equal(created.status, 'collecting');
      assert.equal(created.card, null);
      assert.equal(created.seatPayments.length, 4);
      assert.equal(created.seatPayments[0].host, true);
      assert.ok(created.seatPayments[0].payLink.uri.startsWith('solana:DEMO'));
      assert.match(created.seatPayments[0].payLink.uri, /amount=4\.00/);
      assert.match(created.seatPayments[3].payLink.uri, /amount=3\.99/);
      assert.equal(created.icon, '📺');
    });

    await t.test('seat payments → auto card issue + top-up at 100%', async () => {
      const id = created.id;
      let res = await json(base, 'POST', `/api/splits/${id}/simulate-payment`, { seat: 1 });
      assert.equal(res.status, 200);
      assert.equal(res.data.split.paidSeats, 1);
      assert.equal(res.data.split.card, null);

      res = await json(base, 'POST', `/api/splits/${id}/simulate-payment`, { seat: 2 });
      res = await json(base, 'POST', `/api/splits/${id}/simulate-payment`, { seat: 3 });
      assert.equal(res.data.split.card, null);
      assert.equal(res.data.split.paidSeats, 3);

      // Paying an already-paid seat is rejected
      const dup = await json(base, 'POST', `/api/splits/${id}/simulate-payment`, { seat: 1 });
      assert.equal(dup.status, 409);
      assert.equal(dup.data.error, 'SEAT_ALREADY_PAID');

      res = await json(base, 'POST', `/api/splits/${id}/simulate-payment`, { seat: 4 });
      assert.equal(res.status, 200);
      const split = res.data.split;
      assert.equal(split.paidSeats, 4);
      assert.equal(split.collectedCents, 1599);
      assert.equal(split.progress, 100);
      assert.ok(split.card, 'card issued when all seats are paid');
      assert.match(split.card.id, /^pp_test_[a-f0-9]+$/);
      assert.equal(split.card.balanceCents, 1599);
      assert.equal(split.card.frozen, false);
      assert.equal(split.card.last4, '4242');
      assert.equal(split.card.number, '4242424242424242');
      assert.equal(split.status, 'active');

      const events = res.data.events;
      const count = (type) => events.filter((e) => e.type === type).length;
      assert.equal(count('payment.completed'), 4);
      assert.equal(count('card.issued'), 1);
      assert.equal(count('topup.completed'), 1);
      for (const ev of events) {
        assert.equal(ev.verified, true);
        assert.equal(signPayload(ev.payload, SECRET), ev.signature);
      }
      const topup = events.find((e) => e.type === 'topup.completed');
      assert.match(topup.summary, /\$15\.99/);

      // pay again when funded → conflict
      const again = await json(base, 'POST', `/api/splits/${id}/simulate-payment`, {});
      assert.equal(again.status, 409);
      assert.equal(again.data.error, 'ALREADY_FUNDED');
    });

    await t.test('freeze, unfreeze and renewal charge', async () => {
      const id = created.id;

      let res = await json(base, 'POST', `/api/splits/${id}/freeze`, { freeze: true });
      assert.equal(res.status, 200);
      assert.equal(res.data.split.card.frozen, true);
      assert.equal(res.data.split.card.status, 'frozen');
      assert.ok(res.data.events.some((e) => e.type === 'card.frozen' && e.verified));

      const blocked = await json(base, 'POST', `/api/splits/${id}/simulate-renewal`, {});
      assert.equal(blocked.status, 409);
      assert.equal(blocked.data.error, 'CARD_FROZEN');

      res = await json(base, 'POST', `/api/splits/${id}/freeze`, { freeze: false });
      assert.equal(res.data.split.card.frozen, false);
      assert.ok(res.data.events.some((e) => e.type === 'card.unfrozen' && e.verified));

      res = await json(base, 'POST', `/api/splits/${id}/simulate-renewal`, {});
      assert.equal(res.status, 200);
      const split = res.data.split;
      assert.ok(split.renewalCharge);
      assert.equal(split.renewalCharge.amountCents, 1599);
      assert.equal(split.renewalCharge.merchant, 'YOUTUBE PREMIUM');
      assert.equal(split.card.balanceCents, 0);
      const tx = res.data.events.find((e) => e.type === 'card.transaction');
      assert.ok(tx);
      assert.equal(tx.verified, true);
      assert.match(tx.summary, /YOUTUBE PREMIUM charged \$15\.99 on the card · approved/);
      assert.equal(signPayload(tx.payload, SECRET), tx.signature);

      const twice = await json(base, 'POST', `/api/splits/${id}/simulate-renewal`, {});
      assert.equal(twice.status, 409);
      assert.equal(twice.data.error, 'RENEWAL_ALREADY_PAID');
    });

    await t.test('webhook endpoint: bad signature rejected, valid event applied idempotently', async () => {
      // 1. garbage signature
      const badRes = await fetch(`${base}/webhooks/vibed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vibed-Signature': 'deadbeef' },
        body: JSON.stringify({ id: 'evt_forged', type: 'payment.completed', data: {} }),
      });
      assert.equal(badRes.status, 401);

      // 2. valid signature, wrong secret
      const forgedBody = JSON.stringify({ id: 'evt_forged2', type: 'payment.completed', data: {} });
      const wrongSig = signPayload(forgedBody, 'wrong_secret');
      const wrongRes = await fetch(`${base}/webhooks/vibed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vibed-Signature': wrongSig },
        body: forgedBody,
      });
      assert.equal(wrongRes.status, 401);

      // state unchanged by rejected webhooks
      const netflixBefore = (await json(base, 'GET', '/api/splits/netflix-premium')).data.split;

      // 3. valid signed event for seat 3 of netflix
      const event = {
        id: 'evt_manual_seat3',
        type: 'payment.completed',
        created_at: new Date().toISOString(),
        livemode: false,
        data: {
          payment: {
            id: 'pay_manual_3',
            status: 'completed',
            purpose: 'seat',
            split_id: 'netflix-premium',
            seat: 3,
            amount_usd: 4,
            client_ref: 'netflix-premium',
          },
        },
      };
      const raw = JSON.stringify(event);
      const sig = signPayload(raw, SECRET);
      const post = (body, signature) => fetch(`${base}/webhooks/vibed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vibed-Signature': signature, 'X-Vibed-Event': event.type },
        body,
      });

      let res = await post(raw, sig);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).ok, true);

      const netflixAfter = (await json(base, 'GET', '/api/splits/netflix-premium')).data;
      assert.equal(netflixAfter.split.paidSeats, 3);
      assert.equal(netflixAfter.split.seatPayments[2].status, 'paid');
      const evCount = netflixAfter.events.length;
      const appliedEvents = netflixAfter.events.filter((e) => e.id === 'evt_manual_seat3');
      assert.equal(appliedEvents.length, 1);
      assert.equal(signPayload(appliedEvents[0].payload, SECRET), appliedEvents[0].signature);

      // 4. replay the same event id → duplicate ack, no double ledger entry
      res = await post(raw, sig);
      assert.equal(res.status, 200);
      const replay = await res.json();
      assert.equal(replay.duplicate, true);
      const netflixAgain = (await json(base, 'GET', '/api/splits/netflix-premium')).data;
      assert.equal(netflixAgain.events.length, evCount);
      assert.equal(netflixAgain.split.paidSeats, 3);
      assert.ok(netflixBefore.paidSeats === 2);

      // 5. malformed JSON with valid signature → 400 (signature itself still checked first)
      const junk = '{not json';
      res = await post(junk, signPayload(junk, SECRET));
      assert.equal(res.status, 400);

      // 6. unknown but signed event type → recorded honestly
      const unknown = { id: 'evt_unknown_type', type: 'balance.low', created_at: new Date().toISOString(), data: {} };
      res = await post(JSON.stringify(unknown), signPayload(JSON.stringify(unknown), SECRET));
      assert.equal(res.status, 200);
      const globalEvents = (await json(base, 'GET', '/api/events?limit=5')).data.events;
      assert.equal(globalEvents[0].type, 'balance.low');
    });

    await t.test('state survives a restart without re-seeding', async () => {
      const before = (await json(base, 'GET', '/api/splits/chatgpt-team')).data.split;
      await app.close();

      const restarted = await startApp({ dataDir });
      const state = await json(restarted.base, 'GET', '/api/state');
      assert.equal(state.data.splits.length, 4, 'three seeded splits + one created (no duplicate seed)');
      const after = (await json(restarted.base, 'GET', '/api/splits/chatgpt-team')).data.split;
      assert.equal(after.card.id, before.card.id);
      assert.equal(after.card.balanceCents, 10000);
      assert.equal(after.paidSeats, 4);

      const netflix = (await json(restarted.base, 'GET', '/api/splits/netflix-premium')).data.split;
      assert.equal(netflix.paidSeats, 3, 'manual signed webhook seat payment persisted');
      await restarted.close();
    });
  } finally {
    try { await app.close(); } catch (_) { /* already closed */ }
  }
});

/* -------------------------------------------------------------------------- *
 *  Vibed API mode — exercised with a FAKE sandbox-shaped key and a stubbed
 *  Vibed transport. No real key is used and no request ever leaves the
 *  process; the stub records exactly what the app would have sent.
 * -------------------------------------------------------------------------- */

test('ChipIn API mode (fake vbd_test_ key, stubbed Vibed transport)', async (t) => {
  const FAKE_KEY = 'vbd_test_fake_key_for_tests_not_a_real_secret';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chipin-api-test-'));
  const chipin = createChipInServer({ dataDir: dir, apiKey: FAKE_KEY, webhookSecret: SECRET, seed: true });
  const server = await new Promise((resolve) => {
    const s = chipin.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Stubbed Vibed API transport: records each request instead of sending it.
  const calls = [];
  chipin.service.client.fetchImpl = async (url, opts = {}) => {
    calls.push({
      url,
      method: opts.method,
      headers: opts.headers,
      body: opts.body ? JSON.parse(opts.body) : undefined,
    });
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({
        id: `pay_test_${String(calls.length).padStart(4, '0')}`,
        object: 'payment',
        status: 'waiting',
        purpose: 'seat',
        amount_usd: opts.body ? JSON.parse(opts.body).amount_usd : undefined,
        checkout_url: 'https://vibed.cards/pay/pay_test_stub',
        expires_at: '2027-02-01T12:00:00Z',
      }),
    };
  };

  let apiSplit;
  try {
    await t.test('seed() on an empty disk in API mode: no crash, no Vibed call, splits start unpaid', async () => {
      // Before the fix this threw: TypeError this.client.seatPaid is not a function
      await chipin.ready(base);
      assert.equal(calls.length, 0, 'seeding never calls the Vibed API');

      const health = await json(base, 'GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.mode.id, 'vibed_sandbox');
      assert.equal(health.data.mode.demo, false);

      const state = await json(base, 'GET', '/api/state');
      assert.equal(state.status, 200);
      assert.equal(state.data.mode.id, 'vibed_sandbox');
      assert.equal(state.data.splits.length, 3);
      for (const s of state.data.splits) {
        assert.equal(s.paidSeats, 0, `${s.id} starts with no paid seats in API mode`);
        assert.equal(s.card, null);
      }
      assert.equal(state.data.events.length, 0, 'no demo history is replayed in API mode');
      assert.equal(state.data.stats.cardsIssued, 0);
      assert.equal(chipin.db.seeded, true);
      assert.ok(fs.existsSync(path.join(dir, 'db.json')), 'seeded splits were persisted');
      assert.equal(chipin.service.mode, 'vibed_sandbox');
    });

    await t.test('POST /api/splits rejects any seat below $5.00 in API mode', async () => {
      const roundingEdge = await json(base, 'POST', '/api/splits', { title: 'YouTube Premium', totalUsd: '19.99', seats: 4, renewalDate: '2027-02-01' });
      assert.equal(roundingEdge.status, 400);
      assert.equal(roundingEdge.data.error, 'SEAT_BELOW_MIN');
      assert.match(roundingEdge.data.message, /\$5\.00/);
      assert.match(roundingEdge.data.message, /at least \$20\.00/, 'tells the user the total needed for 4 seats');

      const twoFifty = await json(base, 'POST', '/api/splits', { title: 'iCloud+', totalUsd: '10.00', seats: 4, renewalDate: '2027-02-01' });
      assert.equal(twoFifty.status, 400);
      assert.equal(twoFifty.data.error, 'SEAT_BELOW_MIN');

      const cheap = await json(base, 'POST', '/api/splits', { title: 'Netflix Basic', totalUsd: '8.00', seats: 2, renewalDate: '2027-02-01' });
      assert.equal(cheap.status, 400);
      assert.equal(cheap.data.error, 'SEAT_BELOW_MIN');

      const state = await json(base, 'GET', '/api/state');
      assert.equal(state.data.splits.length, 3, 'rejected splits are not stored');
      assert.equal(calls.length, 0, 'validation is local — no Vibed call');
    });

    await t.test('POST /api/splits accepts seats of exactly $5.00 in API mode', async () => {
      const ok = await json(base, 'POST', '/api/splits', { title: 'ChatGPT Plus', totalUsd: '20.00', seats: 4, renewalDate: '2027-02-01' });
      assert.equal(ok.status, 201);
      apiSplit = ok.data.split;
      assert.match(apiSplit.id, /^spl_[a-f0-9]{8}$/);
      assert.deepEqual(apiSplit.shares, [500, 500, 500, 500]);
      assert.equal(ok.data.mode.id, 'vibed_sandbox');
      assert.equal(calls.length, 0, 'creating a split is local');
    });

    await t.test('API-mode seat payment: below-$5 seats stopped locally, $5 seats sent to POST /payments', async () => {
      // Seeded sample splits are below the API floor → rejected before any HTTP call.
      const low = await json(base, 'POST', '/api/splits/netflix-premium/seats/1/pay', {});
      assert.equal(low.status, 400);
      assert.equal(low.data.error, 'SEAT_BELOW_MIN');
      assert.match(low.data.message, /\$5\.00/);
      assert.equal(calls.length, 0, 'nothing was sent to Vibed for a sub-$5 seat');

      // A $5.00 seat goes through the stubbed Vibed transport with the right body.
      const pay = await json(base, 'POST', `/api/splits/${apiSplit.id}/seats/1/pay`, {});
      assert.equal(pay.status, 200);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://vibed.cards/api/v1/payments');
      assert.equal(calls[0].method, 'POST');
      assert.equal(calls[0].headers.Authorization, `Bearer ${FAKE_KEY}`);
      assert.equal(calls[0].body.type, 'card');
      assert.equal(calls[0].body.card_type, 'online');
      assert.equal(calls[0].body.amount_usd, 5);
      assert.equal(calls[0].body.client_ref, apiSplit.id);
      assert.equal(pay.data.payment.id, 'pay_test_0001');
      assert.equal(pay.data.payment.seat, 1);
      assert.equal(pay.data.payment.amountCents, 500);
      assert.equal(pay.data.payment.sandboxPay, true);
      assert.equal(pay.data.payment.checkoutUrl, 'https://vibed.cards/pay/pay_test_stub');
      assert.ok(chipin.db.payments.pay_test_0001, 'pending payment link recorded');
      assert.equal(pay.data.split.paidSeats, 0, 'seat stays unpaid until the signed payment.completed webhook');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
