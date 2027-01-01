'use strict';

const crypto = require('node:crypto');
const { signPayload } = require('./signature');

/**
 * DemoVibed — the Sandbox Demo Mode issuer.
 *
 * When VIBED_API_KEY is not configured, no real Vibed API call can be made.
 * Instead of faking screens, DemoVibed reproduces the Vibed webhook contract
 * locally: every state change (a seat payment, card issue, top-up, merchant
 * charge, freeze) is turned into a JSON event, signed with the same
 * HMAC-SHA256 `X-Vibed-Signature` scheme as Vibed, and POSTed over HTTP to
 * ChipIn's own `/webhooks/vibed` endpoint, where the signature is verified
 * before the ledger changes. Nothing here touches real money: card ids are
 * `pp_test_…`, card numbers are dummies and the mode is badged everywhere as
 * "Sandbox Demo Mode — no real funds".
 */

class DemoVibed {
  constructor({ db, persist, webhookSecret, getSelfBaseUrl }) {
    this.db = db;
    this.persist = persist;
    this.webhookSecret = webhookSecret;
    this.getSelfBaseUrl = getSelfBaseUrl;
  }

  _id(prefix, bytes = 8) {
    return `${prefix}${crypto.randomBytes(bytes).toString('hex')}`;
  }

  /** Build a Vibed-shaped event, sign it, and deliver it to our own webhook endpoint. */
  async emit(type, data) {
    const event = {
      id: this._id('evt_', 10),
      type,
      created_at: new Date().toISOString(),
      livemode: false,
      data,
    };
    const raw = JSON.stringify(event);
    const signature = signPayload(raw, this.webhookSecret);
    const res = await fetch(`${this.getSelfBaseUrl()}/webhooks/vibed`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Vibed-Signature': signature,
        'X-Vibed-Event': type,
        'x-vibed-test': '1',
      },
      body: raw,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Demo webhook ${type} rejected by /webhooks/vibed (${res.status}): ${text}`);
    }
    return event;
  }

  /** Simulate a member paying their seat in USDC on Solana. */
  async seatPaid({ splitId, seat, amountCents }) {
    const payment = {
      id: this._id('pay_test_', 8),
      object: 'payment',
      status: 'completed',
      purpose: 'seat',
      split_id: splitId,
      seat,
      amount_usd: Math.round(amountCents) / 100,
      pay_currency: 'USDC',
      pay_network: 'solana',
      client_ref: splitId,
      received_usdc: Math.round(amountCents) / 100,
    };
    await this.emit('payment.completed', { payment });
    return payment;
  }

  /** Issue a demo virtual online card (Vibed type "online": no phone, no activation wait). */
  async createCard({ name, clientRef, splitId }) {
    const id = this._id('pp_test_', 10);
    const card = {
      id,
      splitId: splitId || null,
      clientRef: clientRef || null,
      name: name || 'ChipIn card',
      status: 'active',
      type: 'online',
      wallet_method: 'none',
      last4: '4242',
      expiry: '12/29',
      cvv: '123',
      number: '4242424242424242',
      balanceCents: 0,
      frozen: false,
      demo: true,
      createdAt: new Date().toISOString(),
    };
    this.db.cards[id] = card;
    this.persist();
    await this.emit('card.issued', {
      card_id: id,
      client_ref: clientRef || null,
      status: 'active',
      card: { id, type: 'online', last4: card.last4, expiry: card.expiry, name: card.name },
    });
    return { card, charged_usd: 0 };
  }

  /** Load exactly `amountUsd` (demo dollars) onto the card. */
  async topupCard(cardId, amountUsd) {
    const card = this.db.cards[cardId];
    if (!card) throw new Error('Demo card not found');
    await this.emit('topup.completed', {
      card_id: cardId,
      client_ref: card.clientRef || null,
      amount_usd: amountUsd,
      charged_usd: amountUsd,
      status: 'completed',
    });
    return { card_id: cardId, amount_usd: amountUsd, status: 'completed' };
  }

  /** Simulate the subscription merchant charging the card (a purchase on the card). */
  async chargeMerchant(cardId, { merchant, amountUsd, description }) {
    const card = this.db.cards[cardId];
    if (!card) throw new Error('Demo card not found');
    const merchantName = String(merchant || 'MERCHANT').toUpperCase().slice(0, 40);
    await this.emit('card.transaction', {
      card_id: cardId,
      client_ref: card.clientRef || null,
      amount_usd: -Math.abs(Math.round(amountUsd * 100) / 100),
      merchant: merchantName,
      description: description || merchantName,
      status: 'success',
      decline_reason: null,
      date: new Date().toISOString(),
    });
  }

  async freezeCard(cardId) {
    const card = this.db.cards[cardId];
    if (!card) throw new Error('Demo card not found');
    await this.emit('card.frozen', { card_id: cardId, client_ref: card.clientRef || null, status: 'frozen' });
    return { id: cardId, status: 'frozen' };
  }

  async unfreezeCard(cardId) {
    const card = this.db.cards[cardId];
    if (!card) throw new Error('Demo card not found');
    await this.emit('card.unfrozen', { card_id: cardId, client_ref: card.clientRef || null, status: 'active' });
    return { id: cardId, status: 'active' };
  }
}

module.exports = { DemoVibed };
