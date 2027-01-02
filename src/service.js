'use strict';

const crypto = require('node:crypto');
const {
  computeShares,
  centsToUsd,
  formatUsd,
  parseUsd,
  MIN_TOTAL_CENTS,
  MAX_TOTAL_CENTS,
  MIN_SEATS,
  MAX_SEATS,
} = require('./money');
const { verifySignature } = require('./signature');
const { DemoVibed } = require('./demo-vibed');
const { VibedApiClient, VibedApiError } = require('./vibed-client');

const MAX_SPLITS = 60;
const MAX_EVENTS = 500;
const MAX_PROCESSED = 2500;
const SEED_EVENTS_PER_SPLIT = 60;

// Smallest allowed seat share. Sandbox Demo Mode keeps the tiny $0.50 floor so sample
// splits are easy to click through; Vibed API mode has to respect Vibed's own minimum
// of $5.00 for POST /payments (USDC payment links) and for card top-ups.
const MIN_SEAT_CENTS_DEMO = 50;
const MIN_SEAT_CENTS_API = 500;

const MODE_INFO = {
  demo: {
    id: 'demo',
    badge: 'Sandbox Demo Mode — no real funds',
    short: 'Sandbox Demo',
    tone: 'demo',
    demo: true,
  },
  vibed_sandbox: {
    id: 'vibed_sandbox',
    badge: 'Vibed Sandbox (vbd_test_ key) — no real funds',
    short: 'Vibed Sandbox',
    tone: 'sandbox',
    demo: false,
  },
  vibed_live: {
    id: 'vibed_live',
    badge: 'Live · Vibed Cards API · USDC on Solana',
    short: 'Live',
    tone: 'live',
    demo: false,
  },
};

class ChipInError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.name = 'ChipInError';
    this.status = status;
    this.code = code;
  }
}

const STYLE_RULES = [
  [/netflix/i, 'netflix', '🎬'],
  [/chatgpt|openai|\bgpt\b|claude|perplexity|copilot/i, 'openai', '🤖'],
  [/spotify|music|tidal|deezer|soundcloud/i, 'spotify', '🎵'],
  [/youtube/i, 'netflix', '📺'],
  [/disney|hulu|hbo|max|prime video|apple tv|paramount/i, 'violet', '🍿'],
  [/icloud|drive|dropbox|onedrive|cloud|storage|backup/i, 'blue', '☁️'],
  [/game|xbox|playstation|steam|nintendo|discord nitro/i, 'pink', '🎮'],
  [/adobe|figma|canva|photoshop|design|midjourney/i, 'amber', '🎨'],
  [/notion|todo|productivity|slack|linear|obsidian/i, 'cyan', '🗂️'],
  [/duolingo|course|learn|book|kindle|audible/i, 'spotify', '📚'],
];
const FALLBACK_THEMES = ['violet', 'blue', 'amber', 'pink', 'cyan'];

function inferStyle(title) {
  for (const [re, theme, icon] of STYLE_RULES) {
    if (re.test(title)) return { theme, icon };
  }
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  return { theme: FALLBACK_THEMES[hash % FALLBACK_THEMES.length], icon: '✨' };
}

function addDaysISO(from, days) {
  return new Date(from.getTime() + days * 86400000).toISOString().slice(0, 10);
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 2020 || y > 2035) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

class ChipInService {
  constructor({ db, persist, mode, apiKey, webhookSecret, baseUrl = 'http://127.0.0.1:3000' }) {
    this.db = db;
    this.persist = persist;
    this.mode = mode;
    this.webhookSecret = webhookSecret;
    this.selfBaseUrl = baseUrl;

    if (mode === 'demo') {
      this.client = new DemoVibed({
        db,
        persist,
        webhookSecret,
        getSelfBaseUrl: () => this.selfBaseUrl,
      });
    } else {
      this.client = new VibedApiClient({ apiKey });
    }
  }

  get modeInfo() {
    return MODE_INFO[this.mode];
  }

  get isDemo() {
    return this.mode === 'demo';
  }

  /* ------------------------------------------------------------------ *
   *  Lookups & small helpers
   * ------------------------------------------------------------------ */

  findSplit(id) {
    return this.db.splits.find((s) => s.id === id) || null;
  }

  _requireSplit(id) {
    const split = this.findSplit(id);
    if (!split) throw new ChipInError(404, 'SPLIT_NOT_FOUND', 'That split does not exist.');
    return split;
  }

  _findSplitId(clientRef) {
    if (!clientRef) return null;
    const split = this.db.splits.find((s) => s.id === clientRef);
    return split ? split.id : null;
  }

  _touch(split, now = new Date().toISOString()) {
    split.version = (split.version || 0) + 1;
    split.updatedAt = now;
  }

  _allSeatsPaid(split) {
    return split.seatPayments.every((s) => s.status === 'paid');
  }

  _ensureCard(cardId, split, info = {}) {
    if (!cardId) return null;
    let card = this.db.cards[cardId];
    if (!card) {
      card = {
        id: cardId,
        splitId: split ? split.id : null,
        clientRef: split ? split.id : null,
        name: info.name || (split && split.title) || 'ChipIn card',
        status: 'active',
        type: info.type || 'online',
        wallet_method: 'none',
        last4: info.last4 || null,
        expiry: info.expiry || null,
        cvv: null,
        number: null,
        balanceCents: 0,
        frozen: false,
        demo: false,
        createdAt: new Date().toISOString(),
      };
      this.db.cards[cardId] = card;
    } else if (split && !card.splitId) {
      card.splitId = split.id;
    }
    return card;
  }

  /* ------------------------------------------------------------------ *
   *  Seeding (first boot only)
   * ------------------------------------------------------------------ */

  async seed() {
    if (this.db.seeded || this.db.splits.length > 0) {
      this.db.seeded = true;
      this.persist();
      return;
    }
    this.db.seeded = true;
    const now = new Date();
    const defs = [
      { id: 'netflix-premium', title: 'Netflix Premium', totalCents: 1599, seats: 4, theme: 'netflix', icon: '🎬', renewalDate: addDaysISO(now, 5), paid: [1, 2] },
      { id: 'chatgpt-team', title: 'ChatGPT Team', totalCents: 10000, seats: 4, theme: 'openai', icon: '🤖', renewalDate: addDaysISO(now, 9), paid: [1, 2, 3, 4] },
      { id: 'spotify-family', title: 'Spotify Family', totalCents: 1999, seats: 6, theme: 'spotify', icon: '🎵', renewalDate: addDaysISO(now, 3), paid: [1] },
    ];
    for (const def of defs) {
      const shares = computeShares(def.totalCents, def.seats);
      this.db.splits.push({
        id: def.id,
        title: def.title,
        icon: def.icon,
        theme: def.theme,
        totalCents: def.totalCents,
        seats: def.seats,
        renewalDate: def.renewalDate,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        version: 1,
        status: 'collecting',
        seeded: true,
        seatPayments: shares.map((amountCents, i) => ({
          seat: i + 1,
          status: 'unpaid',
          amountCents,
          paidAt: null,
          paymentId: null,
        })),
        cardId: null,
        renewalCharge: null,
      });
    }
    this.persist();

    // Drive the seeded history through the real signed-webhook pipeline — Sandbox Demo Mode only.
    // The Vibed API client has no seatPaid() helper: in API mode real payment.completed webhooks
    // write the history, so the seeded splits simply start with every seat unpaid.
    if (this.isDemo) {
      for (const def of defs) {
        const split = this.findSplit(def.id);
        for (const seat of def.paid) {
          await this.client.seatPaid({ splitId: split.id, seat, amountCents: split.seatPayments[seat - 1].amountCents });
        }
      }
    }
  }

  /* ------------------------------------------------------------------ *
   *  Webhook inbox — HMAC verification + idempotent ledger application
   * ------------------------------------------------------------------ */

  async handleWebhook(rawBody, signature) {
    const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
    const sig = typeof signature === 'string' ? signature : '';

    if (!verifySignature(buf, sig, this.webhookSecret)) {
      return { status: 401, body: { error: 'INVALID_SIGNATURE' } };
    }

    let event;
    try {
      event = JSON.parse(buf.toString('utf8'));
    } catch {
      return { status: 400, body: { error: 'BAD_JSON' } };
    }
    if (!event || typeof event.id !== 'string' || typeof event.type !== 'string' || event.id.length > 120 || event.type.length > 80) {
      return { status: 400, body: { error: 'BAD_EVENT' } };
    }

    if (this.db.processedEvents[event.id]) {
      return { status: 200, body: { ok: true, duplicate: true } };
    }
    this.db.processedEvents[event.id] = new Date().toISOString();
    this._pruneProcessed();

    let result;
    try {
      result = this.applyEvent(event);
    } catch (err) {
      delete this.db.processedEvents[event.id];
      console.error('[chipin] applyEvent failed:', err);
      return { status: 500, body: { error: 'APPLY_FAILED' } };
    }

    const now = new Date().toISOString();
    this._pushEvent({
      id: event.id,
      type: event.type,
      createdAt: typeof event.created_at === 'string' ? event.created_at : now,
      receivedAt: now,
      splitId: result.splitId || null,
      summary: result.summary || event.type,
      payload: buf.toString('utf8'),
      signature: sig.toLowerCase(),
      verified: true,
      source: 'webhook',
    });
    this.persist();

    if (result.fulfillSplitId) {
      try {
        await this._fulfillIfReady(result.fulfillSplitId);
      } catch (err) {
        console.error('[chipin] card fulfilment failed:', err.message);
      }
    }
    return { status: 200, body: { ok: true } };
  }

  _pushEvent(record) {
    this.db.events.unshift(record);
    if (this.db.events.length > MAX_EVENTS) this.db.events.length = MAX_EVENTS;
  }

  _pruneProcessed() {
    const keys = Object.keys(this.db.processedEvents);
    if (keys.length <= MAX_PROCESSED) return;
    keys.sort((a, b) => String(this.db.processedEvents[a]).localeCompare(String(this.db.processedEvents[b])));
    for (const key of keys.slice(0, keys.length - MAX_PROCESSED)) delete this.db.processedEvents[key];
  }

  _recordLocalEvent(type, splitId, summary, payloadObj) {
    const now = new Date().toISOString();
    this._pushEvent({
      id: `local_${crypto.randomBytes(8).toString('hex')}`,
      type,
      createdAt: now,
      receivedAt: now,
      splitId,
      summary,
      payload: JSON.stringify({ type, created_at: now, source: 'direct API call', data: payloadObj }, null, 1),
      signature: null,
      verified: false,
      source: 'api',
    });
  }

  /** Apply one verified Vibed event to the ledger. Returns { splitId, summary, fulfillSplitId? }. */
  applyEvent(event) {
    const now = new Date().toISOString();
    const data = event.data && typeof event.data === 'object' ? event.data : {};

    switch (event.type) {
      case 'payment.completed': {
        const payment = data.payment && typeof data.payment === 'object' ? data.payment : data;
        const pending = payment.id ? this.db.payments[payment.id] : null;
        const splitId = payment.split_id || data.split_id || (pending && pending.splitId) || this._findSplitId(payment.client_ref || data.client_ref);
        const split = splitId ? this.findSplit(splitId) : null;
        if (!split) {
          const anyCents = Math.round((Number(payment.amount_usd) || 0) * 100);
          return { splitId: null, summary: `Customer payment ${formatUsd(anyCents)} completed` };
        }
        const seat = Number(payment.seat || (pending && pending.seat) || 0);
        const paidUsd = Number(payment.amount_usd);
        const amountCents = Number.isFinite(paidUsd) ? Math.round(paidUsd * 100) : (pending ? pending.amountCents : 0);
        let summary;
        if (seat >= 1 && seat <= split.seats) {
          const sp = split.seatPayments[seat - 1];
          if (sp.status !== 'paid') {
            sp.status = 'paid';
            sp.paidAt = now;
            sp.paymentId = payment.id || null;
            if (amountCents > 0) sp.amountCents = amountCents;
          }
          summary = `Seat ${seat} paid ${formatUsd(sp.amountCents)} in USDC on Solana`;
        } else {
          summary = `Member payment ${formatUsd(amountCents)} completed`;
        }
        if (payment.card_id) {
          this._ensureCard(payment.card_id, split, {});
          if (!split.cardId) split.cardId = payment.card_id;
        }
        if (split.cardId) split.status = 'active';
        this._touch(split, now);

        let fulfillSplitId = null;
        if (this.isDemo && !split.cardId && this._allSeatsPaid(split)) fulfillSplitId = split.id;
        return { splitId: split.id, summary, fulfillSplitId };
      }

      case 'card.issued': {
        const cardId = data.card_id;
        if (!cardId) return { splitId: null, summary: 'Virtual card issued' };
        const splitId = this._findSplitId(data.client_ref) || (this.db.cards[cardId] && this.db.cards[cardId].splitId);
        const split = splitId ? this.findSplit(splitId) : null;
        const info = data.card && typeof data.card === 'object' ? data.card : {};
        const card = this._ensureCard(cardId, split, {
          name: info.name,
          type: info.type,
          last4: info.last4,
          expiry: info.expiry,
        });
        if (split) {
          if (!split.cardId) split.cardId = cardId;
          this._touch(split, now);
        }
        const last4 = card.last4 || info.last4;
        return {
          splitId: split ? split.id : null,
          summary: `Vibed virtual online card issued${last4 ? ` · •••• ${last4}` : ''}`,
        };
      }

      case 'topup.completed': {
        const cardId = data.card_id;
        const card = cardId ? this.db.cards[cardId] : null;
        const amountCents = Math.round((Number(data.amount_usd) || 0) * 100);
        const splitId = (card && card.splitId) || this._findSplitId(data.client_ref);
        const split = splitId ? this.findSplit(splitId) : null;
        let balance = amountCents;
        if (card) {
          card.balanceCents = (card.balanceCents || 0) + amountCents;
          card.status = card.frozen ? 'frozen' : 'active';
          balance = card.balanceCents;
          if (split) {
            if (!split.cardId) split.cardId = card.id;
            split.status = 'active';
            this._touch(split, now);
          }
        }
        return {
          splitId: split ? split.id : null,
          summary: `Card topped up ${formatUsd(amountCents)} — card balance ${formatUsd(balance)}`,
        };
      }

      case 'card.transaction': {
        const cardId = data.card_id;
        const card = cardId ? this.db.cards[cardId] : null;
        const deltaCents = Math.round((Number(data.amount_usd) || 0) * 100);
        const status = data.status || 'success';
        const merchant = String(data.merchant || data.description || 'MERCHANT').toUpperCase().slice(0, 40);
        const splitId = (card && card.splitId) || this._findSplitId(data.client_ref);
        const split = splitId ? this.findSplit(splitId) : null;
        if (card && status === 'success') {
          card.balanceCents = (card.balanceCents || 0) + deltaCents;
          if (split) {
            if (deltaCents < 0 && !split.renewalCharge) {
              split.renewalCharge = {
                at: now,
                amountCents: -deltaCents,
                merchant,
                eventId: event.id,
              };
            }
            this._touch(split, now);
          }
        }
        let summary;
        if (status !== 'success') {
          summary = `${merchant} charge ${formatUsd(Math.abs(deltaCents))} declined${data.decline_reason ? ` · ${data.decline_reason}` : ''}`;
        } else if (deltaCents < 0) {
          summary = `${merchant} charged ${formatUsd(-deltaCents)} on the card · approved`;
        } else {
          summary = `Card credit ${formatUsd(deltaCents)} · new balance ${formatUsd(card ? card.balanceCents : deltaCents)}`;
        }
        return { splitId: split ? split.id : null, summary };
      }

      case 'card.frozen':
      case 'card.unfrozen': {
        const cardId = data.card_id;
        const card = cardId ? this.db.cards[cardId] : null;
        const freeze = event.type === 'card.frozen';
        const splitId = (card && card.splitId) || this._findSplitId(data.client_ref);
        const split = splitId ? this.findSplit(splitId) : null;
        if (card) {
          card.frozen = freeze;
          card.status = freeze ? 'frozen' : 'active';
          if (split) this._touch(split, now);
        }
        return {
          splitId: split ? split.id : null,
          summary: freeze ? 'Card frozen by host — payments blocked' : 'Card unfrozen — ready to pay',
        };
      }

      case 'topup.failed':
        return { splitId: this._findSplitId(data.client_ref), summary: 'Card top-up failed — full price returned to the API balance' };

      case 'card.failed':
        return { splitId: this._findSplitId(data.client_ref), summary: 'Card could not be issued — charges refunded in full' };

      case 'card.otp':
        return { splitId: this._findSplitId(data.client_ref), summary: `3-D Secure verification code arrived${data.kind ? ` (${String(data.kind).slice(0, 24)})` : ''}` };

      case 'payment.failed':
        return { splitId: this._findSplitId(data.client_ref), summary: 'Member payment failed — the money sits in the API balance' };

      case 'payment.expired':
        return { splitId: this._findSplitId(data.client_ref), summary: 'USDC payment link expired unpaid' };

      case 'payment.underpaid':
        return { splitId: this._findSplitId(data.client_ref), summary: 'Payment underpaid — credited to the API balance without fee' };

      case 'balance.low':
        return { splitId: null, summary: 'Vibed API balance dropped below $25 — add funds to keep issuing cards' };

      case 'test.ping':
        return { splitId: null, summary: 'Vibed test ping received — endpoint reachable, signature verified' };

      default:
        return { splitId: this._findSplitId(data.client_ref), summary: `${event.type} received` };
    }
  }

  /* ------------------------------------------------------------------ *
   *  Card fulfilment (demo mode)
   * ------------------------------------------------------------------ */

  async _fulfillIfReady(splitId) {
    if (!this.isDemo) return;
    const split = this.findSplit(splitId);
    if (!split || split.cardId || !this._allSeatsPaid(split)) return;

    const cardRes = await this.client.createCard({
      name: `${split.title} · ChipIn`,
      clientRef: split.id,
      splitId: split.id,
    });
    const cardId = cardRes.card.id;
    await this.client.topupCard(cardId, centsToUsd(split.totalCents));
  }

  /* ------------------------------------------------------------------ *
   *  Mutations triggered by the UI
   * ------------------------------------------------------------------ */

  createSplit(input = {}) {
    if (this.db.splits.length >= MAX_SPLITS) {
      throw new ChipInError(409, 'SPLIT_LIMIT_REACHED', 'This demo workspace is full. Open one of the existing splits instead.');
    }
    const rawTitle = typeof input.title === 'string' ? input.title : '';
    const title = rawTitle.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().replace(/\s+/g, ' ');
    if (title.length < 2 || title.length > 48) {
      throw new ChipInError(400, 'INVALID_TITLE', 'Subscription name must be between 2 and 48 characters.');
    }
    const totalCents = parseUsd(input.totalUsd);
    if (totalCents === null) {
      throw new ChipInError(400, 'INVALID_TOTAL', 'Enter a total in USDC with up to 2 decimals (for example 15.99).');
    }
    if (totalCents < MIN_TOTAL_CENTS || totalCents > MAX_TOTAL_CENTS) {
      throw new ChipInError(400, 'INVALID_TOTAL', 'Total must be between $1.00 and $10,000.00.');
    }
    const seats = Number(input.seats);
    if (!Number.isInteger(seats) || seats < MIN_SEATS || seats > MAX_SEATS) {
      throw new ChipInError(400, 'INVALID_SEATS', `Seats must be a whole number from ${MIN_SEATS} to ${MAX_SEATS}.`);
    }
    // Share floor. The smallest share is floor(total / seats), so compare against that.
    const smallestShareCents = Math.floor(totalCents / seats);
    if (this.isDemo) {
      if (smallestShareCents < MIN_SEAT_CENTS_DEMO) {
        throw new ChipInError(400, 'INVALID_TOTAL', 'Each seat needs at least $0.50 — raise the total or use fewer seats.');
      }
    } else if (smallestShareCents < MIN_SEAT_CENTS_API) {
      throw new ChipInError(
        400,
        'SEAT_BELOW_MIN',
        `In Vibed API mode each seat must be at least $5.00 (Vibed's minimum for a USDC payment link and a card top-up). With ${seats} seats the total must be at least ${formatUsd(seats * MIN_SEAT_CENTS_API)} — raise the total or use fewer seats.`,
      );
    }
    if (!isValidDateString(input.renewalDate)) {
      throw new ChipInError(400, 'INVALID_RENEWAL_DATE', 'Pick a valid renewal date (YYYY-MM-DD).');
    }

    let id;
    do {
      id = `spl_${crypto.randomBytes(4).toString('hex')}`;
    } while (this.findSplit(id));

    const nowIso = new Date().toISOString();
    const style = inferStyle(title);
    const shares = computeShares(totalCents, seats);
    const split = {
      id,
      title,
      icon: style.icon,
      theme: style.theme,
      totalCents,
      seats,
      renewalDate: input.renewalDate,
      createdAt: nowIso,
      updatedAt: nowIso,
      version: 1,
      status: 'collecting',
      seatPayments: shares.map((amountCents, i) => ({
        seat: i + 1,
        status: 'unpaid',
        amountCents,
        paidAt: null,
        paymentId: null,
      })),
      cardId: null,
      renewalCharge: null,
    };
    this.db.splits.unshift(split);
    this.persist();
    return split;
  }

  _pickUnpaidSeat(split, seatNum) {
    if (seatNum !== undefined && seatNum !== null && seatNum !== '') {
      const n = Number(seatNum);
      if (!Number.isInteger(n) || n < 1 || n > split.seats) {
        throw new ChipInError(400, 'INVALID_SEAT', `Seat must be between 1 and ${split.seats}.`);
      }
      if (split.seatPayments[n - 1].status === 'paid') {
        throw new ChipInError(409, 'SEAT_ALREADY_PAID', `Seat ${n} is already paid.`);
      }
      return n;
    }
    const next = split.seatPayments.find((s) => s.status === 'unpaid');
    if (!next) throw new ChipInError(409, 'ALREADY_FUNDED', 'Every seat is already paid.');
    return next.seat;
  }

  /** One-tap simulated seat payment (Sandbox Demo Mode). */
  async simulateSeatPayment(splitId, seatNum) {
    const split = this._requireSplit(splitId);
    if (!this.isDemo) {
      throw new ChipInError(409, 'API_MODE', 'In Vibed API mode each seat is paid through its own USDC payment link.');
    }
    if (split.cardId) {
      throw new ChipInError(409, 'ALREADY_FUNDED', 'Every seat is paid and the virtual card is live.');
    }
    const seat = this._pickUnpaidSeat(split, seatNum);
    const sp = split.seatPayments[seat - 1];
    await this.client.seatPaid({ splitId: split.id, seat, amountCents: sp.amountCents });
    await this._fulfillIfReady(split.id); // safety net; usually fulfilled inside the webhook
    return split;
  }

  /** API mode: create a Vibed USDC-on-Solana payment link for one seat. */
  async createSeatPayment(splitId, seatNum) {
    const split = this._requireSplit(splitId);
    if (this.isDemo) {
      await this.simulateSeatPayment(splitId, seatNum);
      return { split, payment: null };
    }
    if (split.cardId) {
      throw new ChipInError(409, 'ALREADY_FUNDED', 'Every seat is paid and the virtual card is live.');
    }
    const seat = this._pickUnpaidSeat(split, seatNum);
    const sp = split.seatPayments[seat - 1];
    // API mode only (demo already returned above): never send Vibed an amount below its $5.00 minimum.
    // This catches splits seeded or created before a Vibed key was configured.
    if (sp.amountCents < MIN_SEAT_CENTS_API) {
      throw new ChipInError(
        400,
        'SEAT_BELOW_MIN',
        `Seat ${seat} is ${formatUsd(sp.amountCents)}. In Vibed API mode a seat payment link needs at least $5.00 (Vibed's minimum for POST /payments and card top-ups), so this split cannot be paid through the API.`,
      );
    }
    let payment;
    if (!split.cardId) {
      payment = await this.client.createPayment({
        type: 'card',
        cardType: 'online',
        amountUsd: centsToUsd(sp.amountCents),
        clientRef: split.id,
        name: `${split.title} · ChipIn`,
      });
    } else {
      payment = await this.client.createPayment({
        type: 'topup',
        cardId: split.cardId,
        amountUsd: centsToUsd(sp.amountCents),
        clientRef: split.id,
      });
    }
    this.db.payments[payment.id] = {
      id: payment.id,
      splitId: split.id,
      seat,
      amountCents: sp.amountCents,
      purpose: payment.purpose || (split.cardId ? 'topup' : 'card'),
      status: payment.status || 'waiting',
      createdAt: new Date().toISOString(),
    };
    this.persist();
    return {
      split,
      payment: {
        id: payment.id,
        seat,
        amountCents: sp.amountCents,
        status: payment.status,
        purpose: payment.purpose,
        checkoutUrl: payment.checkout_url || null,
        solanaPayUrl: payment.solana_pay_url || null,
        payAddress: payment.pay_address || null,
        payAmount: payment.pay_amount || null,
        payCurrency: payment.pay_currency || 'USDC',
        payNetwork: payment.pay_network || 'solana',
        expiresAt: payment.expires_at || null,
        sandboxPay: Boolean(this.client.isTestKey),
      },
    };
  }

  async sandboxPayPayment(paymentId) {
    if (this.mode !== 'vibed_sandbox') {
      throw new ChipInError(409, 'NOT_SANDBOX', 'Paying a payment link from here needs a Vibed sandbox (vbd_test_) key.');
    }
    const pending = this.db.payments[paymentId];
    if (!pending) throw new ChipInError(404, 'PAYMENT_NOT_FOUND', 'No pending seat payment with that id.');
    const result = await this.client.sandboxPayPayment(paymentId);
    pending.status = 'completed';
    this.persist();
    return result;
  }

  _requireCard(split) {
    const card = split.cardId ? this.db.cards[split.cardId] : null;
    if (!card) throw new ChipInError(409, 'NO_CARD', 'The virtual card is issued once every seat is paid.');
    return card;
  }

  /** Simulate the merchant charging the card for the renewal. */
  async simulateRenewal(splitId) {
    const split = this._requireSplit(splitId);
    const card = this._requireCard(split);
    if (split.renewalCharge) {
      throw new ChipInError(409, 'RENEWAL_ALREADY_PAID', 'This renewal is already paid by the card.');
    }
    if (card.frozen) {
      throw new ChipInError(409, 'CARD_FROZEN', 'The card is frozen — unfreeze it before charging.');
    }
    if ((card.balanceCents || 0) < split.totalCents) {
      throw new ChipInError(409, 'INSUFFICIENT_CARD_BALANCE', `Card balance ${formatUsd(card.balanceCents || 0)} is below the bill ${formatUsd(split.totalCents)}.`);
    }
    const merchant = (split.title || 'MERCHANT').toUpperCase();

    if (this.mode === 'demo') {
      await this.client.chargeMerchant(card.id, {
        merchant,
        amountUsd: centsToUsd(split.totalCents),
        description: merchant,
      });
    } else if (this.mode === 'vibed_sandbox') {
      await this.client.sandboxCardTransaction(card.id, {
        amountUsd: centsToUsd(split.totalCents),
        merchant,
        outcome: 'approved',
      });
      card.balanceCents = (card.balanceCents || 0) - split.totalCents;
      split.renewalCharge = { at: new Date().toISOString(), amountCents: split.totalCents, merchant, eventId: null };
      this._touch(split);
      this.persist();
    } else {
      throw new ChipInError(409, 'LIVE_MODE', 'In live mode the merchant charges the card itself; the purchase arrives as a signed card.transaction webhook.');
    }
    return split;
  }

  /** Freeze / unfreeze the card. */
  async setFrozen(splitId, freeze) {
    const split = this._requireSplit(splitId);
    const card = this._requireCard(split);
    if (this.isDemo) {
      if (freeze) await this.client.freezeCard(card.id);
      else await this.client.unfreezeCard(card.id);
    } else {
      const res = freeze ? await this.client.freezeCard(card.id) : await this.client.unfreezeCard(card.id);
      card.frozen = freeze;
      card.status = res.status || (freeze ? 'frozen' : 'active');
      this._touch(split);
      this._recordLocalEvent(
        freeze ? 'card.frozen' : 'card.unfrozen',
        split.id,
        freeze ? 'Card frozen by host — payments blocked' : 'Card unfrozen — ready to pay',
        { card_id: card.id, status: card.status },
      );
      this.persist();
    }
    return split;
  }

  /* ------------------------------------------------------------------ *
   *  Serialization (never leaks secrets or real card details)
   * ------------------------------------------------------------------ */

  _demoSeatPayLink(split, sp) {
    const amount = (sp.amountCents / 100).toFixed(2);
    const label = encodeURIComponent(`${split.title} · Seat ${sp.seat}`);
    const memo = encodeURIComponent(`ChipIn demo · ${split.title} seat ${sp.seat} · no real funds`);
    return {
      demo: true,
      amountCents: sp.amountCents,
      uri: `solana:DEMOchipin1111111111111111111111111111111111?amount=${amount}&spl-token=USDC&reference=demo_${split.id}_seat_${sp.seat}&label=${label}&memo=${memo}`,
    };
  }

  serializeSplit(split) {
    const card = split.cardId ? this.db.cards[split.cardId] : null;
    const paid = split.seatPayments.filter((s) => s.status === 'paid');
    const collectedCents = paid.reduce((sum, s) => sum + s.amountCents, 0);
    const shares = computeShares(split.totalCents, split.seats);

    let cardOut = null;
    if (card) {
      cardOut = {
        id: card.id,
        status: card.frozen ? 'frozen' : card.status || 'active',
        frozen: Boolean(card.frozen),
        last4: card.last4 || null,
        expiry: card.expiry || null,
        type: card.type || 'online',
        balanceCents: card.balanceCents || 0,
        demo: Boolean(card.demo),
      };
      if (this.isDemo && card.demo) {
        cardOut.number = card.number || null;
        cardOut.cvv = card.cvv || null;
      }
    }

    return {
      id: split.id,
      title: split.title,
      icon: split.icon || '✨',
      theme: split.theme || 'violet',
      totalCents: split.totalCents,
      seats: split.seats,
      renewalDate: split.renewalDate,
      createdAt: split.createdAt,
      updatedAt: split.updatedAt,
      version: split.version || 1,
      status: split.status || 'collecting',
      shares,
      seatPayments: split.seatPayments.map((s) => ({
        seat: s.seat,
        host: s.seat === 1,
        status: s.status,
        amountCents: s.amountCents,
        paidAt: s.paidAt || null,
        paymentId: s.paymentId || null,
        payLink: s.status === 'unpaid' && this.isDemo ? this._demoSeatPayLink(split, s) : null,
      })),
      paidSeats: paid.length,
      collectedCents,
      progress: Math.min(100, Math.round((collectedCents / split.totalCents) * 100)),
      card: cardOut,
      renewalCharge: split.renewalCharge || null,
    };
  }

  serializeSummary(split) {
    const card = split.cardId ? this.db.cards[split.cardId] : null;
    const paid = split.seatPayments.filter((s) => s.status === 'paid');
    const collectedCents = paid.reduce((sum, s) => sum + s.amountCents, 0);
    return {
      id: split.id,
      title: split.title,
      icon: split.icon || '✨',
      theme: split.theme || 'violet',
      totalCents: split.totalCents,
      seats: split.seats,
      renewalDate: split.renewalDate,
      status: split.status || 'collecting',
      paidSeats: paid.length,
      collectedCents,
      progress: Math.min(100, Math.round((collectedCents / split.totalCents) * 100)),
      card: card
        ? { status: card.frozen ? 'frozen' : card.status || 'active', frozen: Boolean(card.frozen), balanceCents: card.balanceCents || 0, last4: card.last4 || null }
        : null,
      renewalPaid: Boolean(split.renewalCharge),
    };
  }

  serializeEvent(e) {
    return {
      id: e.id,
      type: e.type,
      createdAt: e.createdAt,
      receivedAt: e.receivedAt,
      splitId: e.splitId || null,
      summary: e.summary,
      signature: e.signature || null,
      shortSignature: e.signature ? `${e.signature.slice(0, 6)}…${e.signature.slice(-6)}` : null,
      verified: Boolean(e.verified),
      source: e.source || 'webhook',
      payload: e.payload || null,
    };
  }

  splitEvents(splitId, limit = SEED_EVENTS_PER_SPLIT) {
    const out = [];
    for (const e of this.db.events) {
      if (e.splitId === splitId) {
        out.push(this.serializeEvent(e));
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  recentEvents(limit = 10) {
    return this.db.events.slice(0, limit).map((e) => this.serializeEvent(e));
  }

  detail(splitId) {
    const split = this._requireSplit(splitId);
    return {
      mode: this.modeInfo,
      split: this.serializeSplit(split),
      events: this.splitEvents(split.id),
    };
  }

  state() {
    const splits = this.db.splits
      .map((s) => this.serializeSummary(s))
      .sort((a, b) => {
        const rank = (x) => (x.card ? 0 : 1);
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
        const av = this.findSplit(a.id);
        const bv = this.findSplit(b.id);
        return String(bv.createdAt).localeCompare(String(av.createdAt));
      });

    let seatsPaid = 0;
    let seatsTotal = 0;
    let collectedCents = 0;
    for (const s of this.db.splits) {
      seatsTotal += s.seats;
      seatsPaid += s.seatPayments.filter((p) => p.status === 'paid').length;
      collectedCents += s.seatPayments.filter((p) => p.status === 'paid').reduce((a, p) => a + p.amountCents, 0);
    }
    const cards = Object.values(this.db.cards);
    const stats = {
      splits: this.db.splits.length,
      seatsPaid,
      seatsTotal,
      collectedCents,
      cardsIssued: cards.length,
      usdcOnCardsCents: cards.reduce((a, c) => a + (c.balanceCents || 0), 0),
      renewalsPaid: this.db.splits.filter((s) => s.renewalCharge).length,
    };
    return { mode: this.modeInfo, splits, events: this.recentEvents(8), stats };
  }
}

module.exports = { ChipInService, ChipInError, MODE_INFO, VibedApiError };
