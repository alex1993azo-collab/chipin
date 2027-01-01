/* ChipIn split page — seats, seat payment links, virtual card controls and the signed webhook ledger. */
(function () {
  'use strict';

  const UI = window.ChipInUI;
  const { el, usd, ICONS } = UI;

  const pathMatch = location.pathname.match(/^\/split\/([^/]+)\/?$/);
  const splitId = pathMatch ? decodeURIComponent(pathMatch[1]) : '';

  const bodyEl = document.getElementById('split-body');
  const notFoundEl = document.getElementById('not-found');
  const heroEl = document.getElementById('split-hero');
  const seatsEl = document.getElementById('seats-panel');
  const shareEl = document.getElementById('share-panel');
  const cardEl = document.getElementById('card-panel');
  const ledgerFeed = document.getElementById('ledger-feed');

  const VCARD_LOGO = '<svg viewBox="0 0 32 32" width="20" height="20" aria-hidden="true"><defs><linearGradient id="vc-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c4b5fd"/><stop offset="1" stop-color="#14f195"/></linearGradient></defs><rect x="4" y="3" width="19" height="19" rx="6" fill="url(#vc-g)" opacity=".5"/><rect x="9" y="9" width="19" height="19" rx="6" fill="url(#vc-g)"/><path d="M19.8 14.4a4.1 4.1 0 1 0 0 7.2" fill="none" stroke="#0a0f1d" stroke-width="2.6" stroke-linecap="round"/></svg>';
  const CONTACTLESS = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8.5 8.5a5 5 0 0 1 0 7M11.5 6.5a8 8 0 0 1 0 11M14.5 4.5a11 11 0 0 1 0 15"/></svg>';

  const expanded = new Set();
  const ui = { revealed: false, busySeat: null, busyAction: null, pendingPayment: null };
  let current = null;
  let lastHash = '';
  let loadedOnce = false;

  /* ---------------- HTTP ---------------- */

  async function api(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || data.error || `Request failed (${res.status})`);
      err.code = data.error;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ---------------- hero ---------------- */

  function fact(label, value, sub) {
    return el('div', { class: 'fact' },
      el('span', { class: 'fact-label' }, label),
      el('strong', null, value),
      sub ? el('span', { class: 'fact-sub' }, sub) : null,
    );
  }

  function renderHero(data) {
    const s = data.split;
    const status = UI.splitStatus(s);
    const ren = UI.renewalInfo(s.renewalDate);
    const perSeat = Math.round(s.totalCents / s.seats);
    const renewalText = ren.diff === 0 ? 'today' : ren.rel;

    heroEl.replaceChildren(
      el('div', { class: 'hero-head' },
        el('div', { class: `tile tile-lg theme-${s.theme}`, 'aria-hidden': 'true' }, s.icon),
        el('div', { class: 'hero-title' },
          el('div', { class: 'title-row' },
            el('h1', null, s.title),
            el('span', { class: `status-chip ${status.cls}` }, status.label),
          ),
          el('p', { class: 'hero-meta' }, `${s.seats} seats · renews ${ren.label} · `, el('strong', null, renewalText)),
        ),
      ),
      el('div', { class: 'hero-progress' },
        el('div', { class: 'progress progress-lg', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(s.progress), 'aria-label': 'Funding progress' },
          el('span', { style: `width:${s.progress}%` }),
        ),
        el('div', { class: 'progress-meta' },
          el('span', null, el('strong', null, `${s.paidSeats} of ${s.seats}`), ' seats paid'),
          el('span', null, `${usd(s.collectedCents)} of ${usd(s.totalCents)} collected`),
        ),
      ),
      el('div', { class: 'hero-facts' },
        fact('Total bill', usd(s.totalCents), 'USDC per month'),
        fact('Per seat', `≈ ${usd(perSeat)}`, 'exact shares below'),
        s.card
          ? fact('Card balance', usd(s.card.balanceCents), s.renewalCharge ? 'renewal already paid' : 'loaded for the bill')
          : fact('Next renewal', ren.label, ren.rel),
      ),
    );
    document.title = `${s.title} · ChipIn`;
  }

  /* ---------------- seats ---------------- */

  function payPanelNode(data) {
    const p = ui.pendingPayment;
    const dismiss = () => { ui.pendingPayment = null; renderSeats(data); };
    const actions = [];
    if (p.checkoutUrl) {
      actions.push(el('a', { class: 'btn btn-primary btn-sm', href: p.checkoutUrl, target: '_blank', rel: 'noopener noreferrer' },
        'Open checkout', el('span', { class: 'btn-ico', html: ICONS.external })));
    }
    if (p.solanaPayUrl || p.payAddress) {
      actions.push(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => UI.copyText(p.solanaPayUrl || p.payAddress, 'Solana Pay link copied') },
        el('span', { class: 'btn-ico', html: ICONS.copy }), 'Copy Solana Pay link'));
    }
    if (p.sandboxPay) {
      actions.push(el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => sandboxPay(p.id) }, 'Sandbox: mark as paid'));
    }
    return el('div', { class: 'pay-panel' },
      el('div', { class: 'pay-panel-head' },
        el('strong', null, `Seat ${p.seat} · ${usd(p.amountCents || 0)} in USDC on Solana`),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss payment link', html: ICONS.close, onclick: dismiss }),
      ),
      el('p', { class: 'hint', style: 'margin:0' }, `Payment ${p.id} · waiting for the signed payment.completed webhook — this page refreshes itself.`),
      p.payAddress ? el('code', { class: 'pay-address' }, p.payAddress) : null,
      el('div', { class: 'pay-panel-actions' }, actions),
    );
  }

  function renderSeats(data) {
    const s = data.split;
    const isDemo = data.mode.demo;
    const busy = ui.busySeat !== null;

    const rows = s.seatPayments.map((sp) => {
      const paid = sp.status === 'paid';
      const isBusySeat = ui.busySeat === sp.seat;
      let right;

      if (paid) {
        right = el('span', { class: 'seat-paid-tag' },
          el('span', { class: 'verified-icon', html: ICONS.check }), 'Paid');
      } else if (s.card) {
        right = el('span', { class: 'seat-paid-tag' }, 'Funded');
      } else {
        const buttons = [];
        if (sp.payLink) {
          buttons.push(el('button', {
            class: 'icon-btn', type: 'button', title: 'Copy USDC payment link', html: ICONS.link,
            'aria-label': `Copy USDC payment link for seat ${sp.seat}`,
            onclick: () => UI.copyText(sp.payLink.uri, `Seat ${sp.seat} USDC payment link copied`),
          }));
        }
        buttons.push(el('button', {
          class: 'btn btn-primary btn-sm', type: 'button', disabled: busy,
          onclick: () => onPaySeat(sp.seat),
        }, isBusySeat ? 'Signing webhook…' : (isDemo ? 'Simulate seat payment' : 'Pay with USDC')));
        right = el('div', { class: 'seat-actions' }, buttons);
      }

      return el('div', { class: `seat ${paid ? 'is-paid' : 'is-open'}` },
        el('div', { class: 'seat-avatar', 'aria-hidden': 'true' }, paid ? el('span', { html: ICONS.check }) : String(sp.seat)),
        el('div', { class: 'seat-info' },
          el('div', { class: 'seat-name' }, `Seat ${sp.seat}`, sp.host ? el('span', { class: 'host-tag' }, 'Host') : null),
          el('div', { class: 'seat-sub' }, `${usd(sp.amountCents)} · `, paid ? `paid ${UI.relativeTime(sp.paidAt)}` : 'waiting for USDC on Solana'),
        ),
        right,
      );
    });

    const children = [
      el('div', { class: 'panel-head' },
        el('h2', { class: 'section-title' }, 'Seats'),
        el('span', { class: 'panel-count' }, `${s.paidSeats} / ${s.seats} paid`),
      ),
      el('div', { class: 'seat-list' }, rows),
      el('p', { class: 'panel-foot-hint' }, isDemo
        ? 'Sandbox Demo Mode: a seat payment signs a real payment.completed webhook and delivers it to /webhooks/vibed — no real funds move.'
        : 'Each seat is paid in USDC on Solana through its own Vibed payment link; Vibed confirms with a signed payment.completed webhook.'),
    ];
    if (ui.pendingPayment) children.push(payPanelNode(data));
    seatsEl.replaceChildren(...children);
  }

  /* ---------------- share ---------------- */

  function renderShare(data) {
    const s = data.split;
    const isDemo = data.mode.demo;
    const joinUrl = `${location.origin}/split/${encodeURIComponent(s.id)}`;
    const unpaid = s.seatPayments.filter((sp) => sp.status === 'unpaid');
    const closed = Boolean(s.card) || unpaid.length === 0;

    const payRows = unpaid.map((sp) => {
      const info = el('div', { class: 'pay-link-info' },
        el('strong', null, `Seat ${sp.seat} · ${usd(sp.amountCents)}`),
        el('span', { class: 'mono', title: sp.payLink ? sp.payLink.uri : 'Vibed USDC payment link' },
          sp.payLink ? sp.payLink.uri : (isDemo ? '' : 'Vibed USDC payment link — created on demand')),
      );
      const action = sp.payLink
        ? el('button', {
            class: 'icon-btn', type: 'button', title: 'Copy USDC payment link', html: ICONS.copy,
            'aria-label': `Copy USDC payment link for seat ${sp.seat}`,
            onclick: () => UI.copyText(sp.payLink.uri, `Seat ${sp.seat} payment link copied`),
          })
        : el('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: ui.busySeat !== null, onclick: () => onPaySeat(sp.seat) }, 'Create link');
      return el('div', { class: 'pay-link-row' }, info, action);
    });

    const kids = [
      el('div', { class: 'panel-head' }, el('h2', { class: 'section-title' }, 'Share this split')),
      el('p', { class: 'panel-sub' }, 'One link. Everyone sees the same live pot, card and signed ledger.'),
      el('div', { class: 'copy-row' },
        el('code', { class: 'copy-value', title: joinUrl }, joinUrl.replace(/^https?:\/\//, '')),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => UI.copyText(joinUrl, 'Join link copied') },
          el('span', { class: 'btn-ico', html: ICONS.copy }), 'Copy'),
      ),
      el('h3', { class: 'share-h3' }, 'USDC on Solana seat links'),
      closed
        ? el('p', { class: 'hint' }, 'Every seat is paid — nothing left to collect.')
        : el('p', { class: 'hint' }, `${unpaid.length} seat${unpaid.length > 1 ? 's' : ''} still open. Each link pins the exact share amount in USDC on Solana.`),
      payRows.length ? el('div', { class: 'pay-links' }, payRows) : null,
      isDemo && unpaid.length
        ? el('p', { class: 'hint', style: 'margin-top:10px;margin-bottom:0' }, 'Demo links are illustrative (prefixed DEMO) — Sandbox Demo Mode moves no real funds.')
        : null,
    ].filter(Boolean);
    shareEl.replaceChildren(...kids);
  }

  /* ---------------- card ---------------- */

  function renderCard(data) {
    const s = data.split;
    const isDemo = data.mode.demo;

    if (!s.card) {
      cardEl.className = 'panel card-panel is-locked';
      cardEl.replaceChildren(
        el('div', { class: 'locked-card', 'aria-hidden': 'true' },
          el('div', { class: 'locked-card-inner' },
            el('span', { class: 'locked-ico', html: ICONS.lock }),
            el('span', null, 'CARD LOCKED'),
          ),
        ),
        el('div', { class: 'locked-copy' },
          el('h2', { class: 'section-title' }, 'Virtual card locked'),
          el('p', null, `Unlocks automatically the moment all ${s.seats} seats are paid. ChipIn then issues a Vibed white-label online card and tops it up with exactly ${usd(s.totalCents)} — no more, no less.`),
          el('p', { class: 'hint', style: 'margin:0' }, s.paidSeats >= s.seats
            ? 'All seats are paid — issuing the card…'
            : `${s.seats - s.paidSeats} seat${s.seats - s.paidSeats === 1 ? '' : 's'} to go.`),
        ),
      );
      return;
    }

    cardEl.className = 'panel card-panel';
    const card = s.card;
    const frozen = card.frozen;
    const ren = UI.renewalInfo(s.renewalDate);
    const status = UI.splitStatus(s);
    const canReveal = isDemo && card.demo && Boolean(card.number);
    const revealed = ui.revealed && canReveal;
    const numberDisplay = revealed ? card.number.replace(/(\d{4})(?=\d)/g, '$1 ') : `•••• •••• •••• ${card.last4 || '••••'}`;
    const expDisplay = card.expiry || '••/••';
    const cvvDisplay = revealed ? (card.cvv || '•••') : '•••';
    const renewal = s.renewalCharge;
    const canCharge = !renewal && !frozen && card.balanceCents >= s.totalCents && ui.busyAction === null;

    const vcard = el('div', { class: 'vcard' + (frozen ? ' is-frozen' : '') },
      el('div', { class: 'vcard-top' },
        el('div', { class: 'vcard-brand' }),
        el('span', { class: 'vcard-issuer' }, 'VIBED'),
      ),
      el('div', { class: 'vcard-mid' },
        el('span', { class: 'vcard-chip' }),
        el('span', { class: 'vcard-wave', html: CONTACTLESS }),
      ),
      el('div', { class: 'vcard-num' }, numberDisplay),
      el('div', { class: 'vcard-bottom' },
        el('div', { class: 'vcard-field' }, el('span', null, 'EXP'), el('strong', null, expDisplay)),
        el('div', { class: 'vcard-field' }, el('span', null, 'CVV'), el('strong', null, cvvDisplay)),
        el('div', { class: 'vcard-field vcard-holder' }, el('span', null, 'CARDHOLDER'), el('strong', null, 'CHIPIN · ONLINE')),
      ),
      frozen ? el('div', { class: 'vcard-frozen' }, el('span', { html: ICONS.snow }), 'FROZEN') : null,
    );
    // Brand row is built node-by-node so the static SVG string stays trusted markup only.
    const brand = vcard.querySelector('.vcard-brand');
    brand.append(
      el('span', { class: 'vcard-logo', html: VCARD_LOGO }),
      'ChipIn',
      el('span', { class: 'vcard-type' }, '· ONLINE'),
    );

    let note;
    let noteClass = '';
    if (renewal) {
      note = `Renewal paid by card — ${renewal.merchant} charged ${usd(renewal.amountCents)} at ${UI.timeLabel(renewal.at)}.`;
      noteClass = 'ok';
    } else if (frozen) {
      note = 'Card is frozen — merchant charges are blocked. Unfreeze the card to charge the renewal.';
      noteClass = 'warn';
    } else if (card.balanceCents >= s.totalCents) {
      note = `Loaded for the next charge · renews ${ren.label} (${ren.rel}).`;
    } else {
      note = `Card balance is below the bill (${usd(s.totalCents)}) — a top-up is needed.`;
      noteClass = 'warn';
    }

    const side = el('div', { class: 'card-side' },
      el('div', { class: 'card-head' },
        el('h2', { class: 'section-title' }, 'Virtual online card'),
        el('span', { class: `status-chip ${status.cls}` }, status.label),
      ),
      el('p', { class: 'card-id' }, 'Vibed card id · ', el('code', null, card.id)),
      el('div', { class: 'balance-row' },
        el('div', null,
          el('span', { class: 'label' }, 'Card balance'),
          el('strong', { class: 'balance' }, usd(card.balanceCents)),
        ),
        canReveal
          ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { ui.revealed = !ui.revealed; renderCard(data); } }, revealed ? 'Hide details' : 'Reveal details')
          : null,
      ),
      el('p', { class: `card-note ${noteClass}` }, note),
      el('div', { class: 'card-actions' },
        el('button', { class: 'btn btn-primary', type: 'button', disabled: !canCharge, onclick: onRenewal },
          renewal ? 'Renewal paid by card ✓' : (ui.busyAction === 'renewal' ? 'Signing webhook…' : `Simulate renewal charge · ${usd(s.totalCents)}`)),
        el('button', { class: 'btn btn-ghost', type: 'button', disabled: ui.busyAction !== null, onclick: () => onFreeze(!frozen) },
          ui.busyAction === 'freeze' ? 'Signing webhook…' : (frozen ? 'Unfreeze card' : 'Freeze card')),
      ),
      el('p', { class: 'hint', style: 'margin:0' }, isDemo
        ? 'Sandbox Demo Mode: the renewal charge sends a signed card.transaction webhook through /webhooks/vibed, and freeze/unfreeze sign card.frozen / card.unfrozen.'
        : 'Merchant purchases arrive as signed card.transaction webhooks from Vibed; freeze and unfreeze call the Vibed Card API directly.'),
    );

    cardEl.replaceChildren(el('div', { class: 'card-layout' }, vcard, side));
  }

  /* ---------------- actions ---------------- */

  async function onPaySeat(seat) {
    if (ui.busySeat !== null || !current) return;
    const before = current.split;
    const isDemo = current.mode.demo;
    ui.busySeat = seat;
    renderSeats(current);
    renderShare(current);

    try {
      if (isDemo) {
        const res = await api(`/api/splits/${encodeURIComponent(splitId)}/simulate-payment`, { seat });
        await load(true);
        if (!before.card && res.split.card) {
          UI.toast(`All ${res.split.seats} seats paid — virtual card issued & topped up with ${usd(res.split.totalCents)}`);
        } else {
          UI.toast(`Seat ${seat} paid ${usd(res.split.seatPayments[seat - 1].amountCents)} — payment.completed verified`);
        }
      } else {
        const res = await api(`/api/splits/${encodeURIComponent(splitId)}/seats/${seat}/pay`, {});
        if (res.payment) {
          ui.pendingPayment = {
            seat,
            amountCents: before.seatPayments[seat - 1].amountCents,
            ...res.payment,
          };
        }
        await load(true);
        UI.toast('USDC payment link ready — open the checkout to pay');
      }
    } catch (err) {
      UI.toast(err.message || 'Payment could not be started');
    } finally {
      ui.busySeat = null;
      if (current) {
        renderSeats(current);
        renderShare(current);
      }
    }
  }

  async function sandboxPay(paymentId) {
    try {
      await api(`/api/payments/${encodeURIComponent(paymentId)}/sandbox-pay`, {});
      ui.pendingPayment = null;
      UI.toast('Sandbox payment settled — waiting for the signed webhook');
      await load(true);
    } catch (err) {
      UI.toast(err.message || 'Sandbox payment failed');
    }
  }

  async function onRenewal() {
    if (ui.busyAction || !current) return;
    ui.busyAction = 'renewal';
    renderCard(current);
    try {
      const res = await api(`/api/splits/${encodeURIComponent(splitId)}/simulate-renewal`, {});
      await load(true);
      const rc = res.split.renewalCharge;
      if (rc) UI.toast(`${rc.merchant} charged ${usd(rc.amountCents)} — card.transaction verified`);
      else UI.toast('Merchant charge requested — waiting for the signed webhook');
    } catch (err) {
      UI.toast(err.message || 'Renewal charge failed');
    } finally {
      ui.busyAction = null;
      if (current) renderCard(current);
    }
  }

  async function onFreeze(freeze) {
    if (ui.busyAction || !current) return;
    ui.busyAction = 'freeze';
    renderCard(current);
    try {
      await api(`/api/splits/${encodeURIComponent(splitId)}/freeze`, { freeze });
      await load(true);
      UI.toast(freeze ? 'Card frozen — payments blocked' : 'Card unfrozen — ready to pay');
    } catch (err) {
      UI.toast(err.message || 'Could not change the card state');
    } finally {
      ui.busyAction = null;
      if (current) renderCard(current);
    }
  }

  /* ---------------- load / render ---------------- */

  function render(data) {
    current = data;
    UI.renderModeBadge(data.mode);
    renderHero(data);
    renderSeats(data);
    renderShare(data);
    renderCard(data);
    UI.renderFeed(ledgerFeed, data.events, {
      expanded,
      emptyText: 'No events yet — pay the first seat to start the signed ledger.',
    });
  }

  function showNotFound() {
    bodyEl.hidden = true;
    notFoundEl.hidden = false;
    document.title = 'Split not found · ChipIn';
  }

  async function load(force) {
    if (!splitId) { showNotFound(); return; }
    const res = await fetch(`/api/splits/${encodeURIComponent(splitId)}`, { headers: { Accept: 'application/json' } });
    if (res.status === 404) { showNotFound(); return; }
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    const data = await res.json();
    const hash = `${data.split.version}:${data.events.length}:${data.events[0] ? data.events[0].id : ''}:${data.mode.id}`;
    if (!force && loadedOnce && hash === lastHash) return;
    lastHash = hash;
    loadedOnce = true;
    render(data);
  }

  /* ---------------- boot ---------------- */

  if (!splitId) {
    showNotFound();
    return;
  }

  (async () => {
    try {
      await load(true);
      if (current && new URLSearchParams(location.search).get('new') === '1') {
        UI.toast('Split created — copy the link and share it');
        history.replaceState(null, '', location.pathname);
      }
    } catch (err) {
      UI.toast('Could not load this split — retrying');
    }
  })();

  UI.startPolling(() => load(false), 2500);
})();
