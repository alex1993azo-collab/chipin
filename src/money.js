'use strict';

/**
 * Money helpers. Every amount inside ChipIn is stored as an integer number of
 * US cents so arithmetic stays exact (no floating point drift in the ledger).
 */

const MIN_TOTAL_CENTS = 100; // $1.00
const MAX_TOTAL_CENTS = 10000 * 100; // $10,000.00
const MIN_SEATS = 2;
const MAX_SEATS = 12;

/** Parse a user supplied USD amount ("15.99" or 15.99) into integer cents. Returns null if invalid. */
function parseUsd(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null;
    const cents = Math.round(input * 100);
    if (Math.abs(cents / 100 - input) > 1e-6) return null;
    return cents;
  }
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return Number.isFinite(cents) ? cents : null;
}

/** Exact per-seat shares in cents. The first `remainder` seats carry one extra cent. */
function computeShares(totalCents, seats) {
  const base = Math.floor(totalCents / seats);
  const remainder = totalCents % seats;
  return Array.from({ length: seats }, (_, i) => base + (i < remainder ? 1 : 0));
}

/** Integer cents -> plain number of dollars (e.g. 1599 -> 15.99). */
function centsToUsd(cents) {
  return Math.round(cents) / 100;
}

/** Integer cents -> "$1,234.56" (with a leading minus when negative). */
function formatUsd(cents) {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}$${whole}.${frac}`;
}

module.exports = {
  MIN_TOTAL_CENTS,
  MAX_TOTAL_CENTS,
  MIN_SEATS,
  MAX_SEATS,
  parseUsd,
  computeShares,
  centsToUsd,
  formatUsd,
};
