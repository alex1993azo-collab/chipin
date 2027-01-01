'use strict';

/**
 * VibedClient — server-side client for the Vibed White-label Cards API.
 *
 *   Base URL : https://vibed.cards/api/v1
 *   Auth     : Authorization: Bearer <VIBED_API_KEY>   (server only, never in the browser)
 *
 * The key is read from the environment (VIBED_API_KEY). A `vbd_test_` key hits the
 * Vibed sandbox (fake $1,000 balance, pp_test_ cards, nothing real moves); a
 * `vbd_live_` key moves real money. When no key is configured ChipIn runs in
 * Sandbox Demo Mode and this client is not called at all (see demo-vibed.js).
 */

const DEFAULT_BASE_URL = 'https://vibed.cards/api/v1';

class VibedApiError extends Error {
  constructor(status, code, message, body) {
    super(message || code || `Vibed API error (${status})`);
    this.name = 'VibedApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

class VibedApiClient {
  constructor({ apiKey, baseUrl = DEFAULT_BASE_URL, fetchImpl = globalThis.fetch } = {}) {
    if (!apiKey) throw new Error('VibedApiClient requires VIBED_API_KEY');
    this.apiKey = apiKey;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
  }

  get isTestKey() {
    return this.apiKey.startsWith('vbd_test_');
  }

  async _request(method, path, { body, idempotencyKey } = {}) {
    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let res;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new VibedApiError(0, 'NETWORK_ERROR', `Could not reach Vibed: ${err.message}`);
    }

    let parsed = null;
    const text = await res.text();
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) {
      const code = (parsed && (parsed.error || parsed.code)) || `HTTP_${res.status}`;
      const message = (parsed && (parsed.message || parsed.error_description)) || res.statusText;
      throw new VibedApiError(res.status, code, message, parsed);
    }
    return parsed || {};
  }

  /** POST /cards — issue a virtual card. ChipIn always issues type "online" (no phone, no activation wait). */
  async createCard({ name, email, clientRef, type = 'online' } = {}) {
    const body = { type, name, client_ref: clientRef };
    if (email) body.email = email;
    return this._request('POST', '/cards', { body, idempotencyKey: `card-${clientRef}-${Date.now()}` });
  }

  /** GET /cards/{id}  (reveal=true returns number/cvv/expiry — cardholder only, never log it). */
  async getCard(cardId, { reveal = false } = {}) {
    const qs = reveal ? '?reveal=true' : '';
    return this._request('GET', `/cards/${encodeURIComponent(cardId)}${qs}`);
  }

  /** POST /cards/{id}/topup — load exactly `amount` USD onto the card. */
  async topupCard(cardId, amountUsd, idempotencyKey) {
    return this._request('POST', `/cards/${encodeURIComponent(cardId)}/topup`, {
      body: { amount: amountUsd },
      idempotencyKey: idempotencyKey || `topup-${cardId}-${Date.now()}`,
    });
  }

  /** POST /cards/{id}/freeze */
  async freezeCard(cardId) {
    return this._request('POST', `/cards/${encodeURIComponent(cardId)}/freeze`, { body: {} });
  }

  /** POST /cards/{id}/unfreeze */
  async unfreezeCard(cardId) {
    return this._request('POST', `/cards/${encodeURIComponent(cardId)}/unfreeze`, { body: {} });
  }

  /** GET /cards/{id}/transactions */
  async listCardTransactions(cardId) {
    return this._request('GET', `/cards/${encodeURIComponent(cardId)}/transactions`);
  }

  /**
   * POST /payments — a customer payment link in USDC on Solana.
   * `type: "card"` creates the online card on payment; `type: "topup"` loads an existing card.
   */
  async createPayment({ type, cardId, amountUsd, clientRef, name, email, cardType = 'online' }, idempotencyKey) {
    const body = { type, amount_usd: amountUsd, client_ref: clientRef };
    if (type === 'topup') body.card_id = cardId;
    if (type === 'card') {
      body.card_type = cardType;
      if (name) body.name = name;
      if (email) body.email = email;
    }
    return this._request('POST', '/payments', {
      body,
      idempotencyKey: idempotencyKey || `pay-${clientRef}-${Date.now()}`,
    });
  }

  /** GET /payments/{id} */
  async getPayment(paymentId) {
    return this._request('GET', `/payments/${encodeURIComponent(paymentId)}`);
  }

  /** GET /balance */
  async getBalance() {
    return this._request('GET', '/balance');
  }

  /** POST /sandbox/payments/{id}/pay — sandbox only: pretend the customer paid the link. */
  async sandboxPayPayment(paymentId) {
    if (!this.isTestKey) throw new VibedApiError(400, 'SANDBOX_ONLY', 'Sandbox endpoints need a vbd_test_ key');
    return this._request('POST', `/sandbox/payments/${encodeURIComponent(paymentId)}/pay`, { body: {} });
  }

  /** POST /sandbox/cards/{id}/transactions — sandbox only: simulate a merchant purchase / decline. */
  async sandboxCardTransaction(cardId, { amountUsd, merchant, outcome = 'approved' }) {
    if (!this.isTestKey) throw new VibedApiError(400, 'SANDBOX_ONLY', 'Sandbox endpoints need a vbd_test_ key');
    return this._request('POST', `/sandbox/cards/${encodeURIComponent(cardId)}/transactions`, {
      body: { amount_usd: amountUsd, merchant, outcome },
    });
  }
}

module.exports = { VibedApiClient, VibedApiError, DEFAULT_BASE_URL };
