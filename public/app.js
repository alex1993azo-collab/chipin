/* ChipIn home page — live splits grid, stats and signed webhook feed. */
(function () {
  'use strict';

  const UI = window.ChipInUI;
  const { el, usd, ICONS } = UI;

  const grid = document.getElementById('split-grid');
  const feed = document.getElementById('home-feed');
  const statSeats = document.getElementById('stat-seats');
  const statSeatsSub = document.getElementById('stat-seats-sub');
  const statUsdc = document.getElementById('stat-usdc');
  const statCards = document.getElementById('stat-cards');
  const statCardsSub = document.getElementById('stat-cards-sub');

  const expanded = new Set();
  let lastHash = '';
  let firstLoad = true;

  /* ---------------- rendering ---------------- */

  function renderStats(stats) {
    statSeats.textContent = `${stats.seatsPaid} / ${stats.seatsTotal}`;
    statSeatsSub.textContent = `across ${stats.splits} split${stats.splits === 1 ? '' : 's'}`;
    statUsdc.textContent = usd(stats.collectedCents);
    statCards.textContent = String(stats.cardsIssued);
    statCardsSub.textContent = stats.usdcOnCardsCents > 0
      ? `${usd(stats.usdcOnCardsCents)} loaded on cards`
      : 'Vibed white-label';
  }

  function splitCard(s) {
    const status = UI.splitStatus(s);
    const ren = UI.renewalInfo(s.renewalDate);
    const perSeat = Math.round(s.totalCents / s.seats);
    const amountLabel = s.card ? 'Card balance' : 'Per seat';
    const amountValue = s.card ? usd(s.card.balanceCents) : `≈ ${usd(perSeat)}`;

    return el('a', { class: 'split-card', href: `/split/${encodeURIComponent(s.id)}` },
      el('div', { class: 'split-top' },
        el('div', { class: `tile theme-${s.theme}`, 'aria-hidden': 'true' }, s.icon),
        el('div', { class: 'split-title' },
          el('h3', null, s.title),
          el('p', { title: `Renews ${ren.label}` }, `${s.seats} seats · ${ren.short}`),
        ),
        el('span', { class: `status-chip ${status.cls}` }, status.label),
      ),
      el('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(s.progress), 'aria-label': `${s.paidSeats} of ${s.seats} seats paid` },
        el('span', { style: `width:${s.progress}%` }),
      ),
      el('div', { class: 'progress-meta' },
        el('span', null, `${usd(s.collectedCents)} of ${usd(s.totalCents)}`),
        el('span', null, `${s.paidSeats} / ${s.seats} seats paid`),
      ),
      el('div', { class: 'split-foot' },
        el('div', { class: 'split-amt' },
          el('span', { class: 'label' }, amountLabel),
          el('strong', null, amountValue),
        ),
        el('span', { class: 'go' }, 'Open split', el('span', { class: 'go-icon', html: ICONS.arrow })),
      ),
    );
  }

  function renderSplits(splits) {
    grid.replaceChildren();
    if (!splits.length) {
      grid.append(el('div', { class: 'feed-empty' },
        el('p', null, 'No splits yet. Create the first one with the button above.'),
      ));
      return;
    }
    for (const s of splits) grid.append(splitCard(s));
  }

  /* ---------------- data ---------------- */

  async function load(force) {
    const res = await fetch('/api/state', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`State request failed (${res.status})`);
    const data = await res.json();

    const hash = JSON.stringify([
      data.mode && data.mode.id,
      data.splits.map((s) => [s.id, s.paidSeats, s.status, s.renewalPaid, s.card && s.card.balanceCents, s.card && s.card.status]),
      data.events.map((e) => e.id),
      data.stats,
    ]);
    if (!force && hash === lastHash) return;
    lastHash = hash;

    UI.renderModeBadge(data.mode);
    renderStats(data.stats);
    renderSplits(data.splits);
    UI.renderFeed(feed, data.events, {
      expanded,
      emptyText: 'No webhook events yet. Create a split and pay a seat to wake the ledger.',
    });
    firstLoad = false;
  }

  function showLoadError(err) {
    if (!firstLoad) return;
    grid.replaceChildren(el('div', { class: 'feed-empty' },
      el('p', null, 'Could not load splits right now. Retrying…'),
    ));
    console.warn('[chipin] initial load failed:', err.message);
  }

  /* ---------------- create split modal ---------------- */

  const dialog = document.getElementById('create-dialog');
  const form = document.getElementById('create-form');
  const fTitle = document.getElementById('f-title');
  const fTotal = document.getElementById('f-total');
  const fSeats = document.getElementById('f-seats');
  const fDate = document.getElementById('f-date');
  const preview = document.getElementById('share-preview');
  const formError = document.getElementById('form-error');
  const submitBtn = document.getElementById('create-submit');

  function isoDatePlus(days) {
    const d = new Date(Date.now() + days * 86400000);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function updatePreview() {
    const raw = fTotal.value.trim().replace(/^\$/, '');
    const total = parseFloat(raw);
    const seats = parseInt(fSeats.value, 10);
    const totalValid = /^\d{1,7}(\.\d{1,2})?$/.test(raw) && Number.isFinite(total) && total > 0;
    const seatsValid = Number.isInteger(seats) && seats >= 2 && seats <= 12;
    if (!totalValid || !seatsValid) {
      preview.textContent = `${seatsValid ? seats : '—'} seats · enter a total to see the per-seat share`;
      return;
    }
    const perSeat = total / seats;
    preview.textContent = `${seats} seats · about ${usd(Math.round(perSeat * 100))} each · ${usd(Math.round(total * 100))} per month`;
  }

  function openDialog() {
    formError.textContent = '';
    if (!fDate.value) fDate.value = isoDatePlus(7);
    dialog.showModal();
    updatePreview();
    fTitle.focus();
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
  }

  document.querySelectorAll('[data-open-create]').forEach((btn) => btn.addEventListener('click', openDialog));
  document.getElementById('create-close').addEventListener('click', closeDialog);
  dialog.addEventListener('click', (ev) => {
    if (ev.target === dialog) closeDialog();
  });
  [fTitle, fTotal, fSeats, fDate].forEach((input) => {
    input.addEventListener('input', () => {
      formError.textContent = '';
      updatePreview();
    });
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    formError.textContent = '';
    const title = fTitle.value.trim();
    const totalUsd = fTotal.value.trim();
    const seats = Number(fSeats.value);
    const renewalDate = fDate.value;

    if (title.length < 2) { formError.textContent = 'Give the subscription a name (2–48 characters).'; fTitle.focus(); return; }
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(totalUsd.replace(/^\$/, '')) || !(parseFloat(totalUsd.replace(/^\$/, '')) > 0)) {
      formError.textContent = 'Enter the monthly total in USDC, for example 15.99.'; fTotal.focus(); return;
    }
    if (!Number.isInteger(seats) || seats < 2 || seats > 12) { formError.textContent = 'Seats must be a whole number from 2 to 12.'; fSeats.focus(); return; }
    if (!renewalDate) { formError.textContent = 'Pick the next renewal date.'; fDate.focus(); return; }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Creating…';
    try {
      const res = await fetch('/api/splits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ title, totalUsd: totalUsd.replace(/^\$/, ''), seats, renewalDate }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        formError.textContent = data.message || data.error || 'Could not create the split.';
        return;
      }
      window.location.href = `/split/${encodeURIComponent(data.split.id)}?new=1`;
    } catch (err) {
      formError.textContent = 'Network error — check your connection and try again.';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Create split';
    }
  });

  /* ---------------- boot ---------------- */

  load(true).catch(showLoadError);
  UI.startPolling(() => load(false), 4000);
})();
