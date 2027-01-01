'use strict';

const crypto = require('node:crypto');

/**
 * Vibed webhook signatures: hex HMAC-SHA256 of the exact raw request body,
 * keyed with the webhook secret, sent in the `X-Vibed-Signature` header.
 */

function signPayload(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function verifySignature(payload, signature, secret) {
  if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  if (typeof secret !== 'string' || secret.length === 0) return false;
  const expected = Buffer.from(signPayload(payload, secret), 'hex');
  const given = Buffer.from(signature, 'hex');
  if (expected.length !== given.length) return false;
  return crypto.timingSafeEqual(expected, given);
}

module.exports = { signPayload, verifySignature };
