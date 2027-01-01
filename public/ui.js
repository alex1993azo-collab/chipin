/* ChipIn shared UI helpers — tiny DOM builder, money/date formatting, signed-webhook feed. */
(function () {
  'use strict';

  const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

  function usd(cents) {
    return usdFmt.format((Number(cents) || 0) / 100);
  }

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'html') node.innerHTML = v; // static, trusted SVG strings only
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return node;
  }

  const svg = (inner) =>
    `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

  const ICONS = {
    pay: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7.5v9M8.5 13l3.5 3.5 3.5-3.5"/>'),
    card: svg('<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M2.5 9.8h19"/>'),
    topup: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>'),
    bag: svg('<path d="M5.5 8h13l1 12.5h-15L5.5 8z"/><path d="M9 8a3 3 0 0 1 6 0"/>'),
    snow: svg('<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9"/><path d="M9.5 4.5L12 6l2.5-1.5M9.5 19.5L12 18l2.5 1.5"/>'),
    check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    copy: svg('<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/>'),
    link: svg('<path d="M10 14a4.5 4.5 0 0 0 6.4 0l2.6-2.6a4.5 4.5 0 0 0-6.4-6.4L11.5 6"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-2.6 2.6a4.5 4.5 0 0 0 6.4 6.4L12.5 18"/>'),
    lock: svg('<rect x="5" y="11" width="14" height="9.5" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
    shield: svg('<path d="M12 3l7 2.8v5.4c0 4.3-2.9 7.7-7 9.3-4.1-1.6-7-5-7-9.3V5.8L12 3z"/><path d="M8.8 12.2l2.2 2.2 4.2-4.4"/>'),
    arrow: svg('<path d="M5 12h14M13 6l6 6-6 6"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    bolt: svg('<path d="M13 2L4.5 13.5H11L10 22l8.5-11.5H12L13 2z"/>'),
    chevron: svg('<path d="M6 9l6 6 6-6"/>'),
    dot: svg('<circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/>'),
    external: svg('<path d="M14 5h5v5M19 5l-8 8M19 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10"/>'),
  };

  /* ---------- dates ---------- */

  function parseDateOnly(str) {
    const parts = String(str || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return new Date(NaN);
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function renewalInfo(dateStr) {
    const d = parseDateOnly(dateStr);
    if (Number.isNaN(d.getTime())) return { label: String(dateStr || '—'), short: String(dateStr || '—'), rel: '', diff: 0 };
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diff = Math.round((d - today) / 86400000);
    const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const short = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    let rel;
    if (diff === 0) rel = 'today';
    else if (diff === 1) rel = 'tomorrow';
    else if (diff > 1) rel = `in ${diff} days`;
    else if (diff === -1) rel = 'yesterday';
    else rel = `${Math.abs(diff)} days ago`;
    return { label, short, rel, diff };
  }

  function timeLabel(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  }

  function relativeTime(iso) {
    const d = new Date(iso);
    const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return `${s}s ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const days = Math.round(h / 24);
    return `${days}d ago`;
  }

  /* ---------- status ---------- */

  function splitStatus(s) {
    if (s.card) {
      if (s.renewalCharge || s.renewalPaid) return { key: 'paid', label: 'Renewal paid', cls: 'chip-paid' };
      if (s.card.frozen) return { key: 'frozen', label: 'Card frozen', cls: 'chip-frozen' };
      return { key: 'active', label: 'Card active', cls: 'chip-active' };
    }
    return { key: 'collecting', label: `Collecting · ${s.paidSeats}/${s.seats}`, cls: 'chip-collecting' };
  }

  function eventMeta(type) {
    if (type === 'payment.completed') return { icon: 'pay', tone: 'teal' };
    if (type === 'card.issued') return { icon: 'card', tone: 'violet' };
    if (type === 'topup.completed') return { icon: 'topup', tone: 'blue' };
    if (type === 'card.transaction') return { icon: 'bag', tone: 'amber' };
    if (type === 'card.frozen' || type === 'card.unfrozen') return { icon: 'snow', tone: 'ice' };
    if (['payment.failed', 'topup.failed', 'card.failed', 'payment.expired', 'payment.underpaid'].includes(type)) {
      return { icon: 'bolt', tone: 'red' };
    }
    if (type === 'test.ping') return { icon: 'shield', tone: 'violet' };
    return { icon: 'dot', tone: 'muted' };
  }

  /* ---------- toast + clipboard ---------- */

  let toastTimer = null;
  function toast(message) {
    const node = document.getElementById('toast');
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2200);
  }

  async function copyText(text, okMessage) {
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (_) { /* fall through */ }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (_) { ok = false; }
    }
    toast(ok ? (okMessage || 'Copied to clipboard') : 'Could not copy — select the text manually');
    return ok;
  }

  /* ---------- signed webhook feed ---------- */

  function prettyPayload(raw) {
    if (!raw) return '';
    try { return JSON.stringify(JSON.parse(raw), null, 2); } catch (_) { return String(raw); }
  }

  const seenByContainer = new WeakMap();

  function renderFeed(container, events, opts = {}) {
    const expanded = opts.expanded || new Set();
    const emptyText = opts.emptyText || 'No webhook events yet — pay a seat to start the ledger.';
    const firstRender = !seenByContainer.has(container);
    const seen = seenByContainer.get(container) || new Set();
    container.replaceChildren();

    if (!events || events.length === 0) {
      container.append(el('div', { class: 'feed-empty' },
        el('span', { class: 'feed-empty-icon', html: ICONS.shield }),
        el('p', { text: emptyText }),
      ));
      return;
    }

    for (const ev of events) {
      const meta = eventMeta(ev.type);
      const isNew = !firstRender && !seen.has(ev.id);
      seen.add(ev.id);
      const isOpen = expanded.has(ev.id);
      const payloadEl = el('pre', { class: 'event-payload', hidden: !isOpen }, prettyPayload(ev.payload));

      const verifiedBadge = ev.verified
        ? el('span', { class: 'verified-badge', title: 'HMAC-SHA256 of the raw body verified against X-Vibed-Signature' },
          el('span', { class: 'verified-icon', html: ICONS.check }), 'HMAC verified')
        : el('span', { class: 'verified-badge verified-api', title: 'Recorded from a direct Vibed API call' }, 'API call');

      const toggleBtn = el('button', {
        class: 'event-expand' + (isOpen ? ' open' : ''),
        type: 'button',
        'aria-expanded': String(isOpen),
        'aria-label': 'View signed payload',
        html: ICONS.chevron,
        onclick: () => {
          const nowOpen = !payloadEl.hidden;
          payloadEl.hidden = nowOpen;
          toggleBtn.classList.toggle('open', !nowOpen);
          toggleBtn.setAttribute('aria-expanded', String(!nowOpen));
          if (nowOpen) expanded.delete(ev.id); else expanded.add(ev.id);
        },
      });

      const row = el('article', { class: `event tone-${meta.tone}` + (ev.verified ? '' : ' is-local') + (isNew ? ' is-new' : '') },
        el('div', { class: 'event-icon', html: ICONS[meta.icon] || ICONS.dot }),
        el('div', { class: 'event-body' },
          el('div', { class: 'event-line' },
            el('code', { class: 'event-type', text: ev.type }),
            el('span', { class: 'event-summary', text: ev.summary || '' }),
          ),
          el('div', { class: 'event-meta' },
            el('time', { class: 'event-time', datetime: ev.createdAt || '', title: ev.createdAt || '' }, timeLabel(ev.createdAt)),
            el('span', { class: 'sep', text: '·' }),
            el('span', { class: 'event-rel', text: relativeTime(ev.receivedAt || ev.createdAt) }),
            ev.shortSignature ? el('span', { class: 'sep', text: '·' }) : null,
            ev.shortSignature ? el('span', { class: 'event-sig', title: 'X-Vibed-Signature', text: `sig ${ev.shortSignature}` }) : null,
          ),
        ),
        verifiedBadge,
        toggleBtn,
        payloadEl,
      );
      container.append(row);
    }
    seenByContainer.set(container, seen);
  }

  /* ---------- mode badge ---------- */

  function renderModeBadge(mode) {
    if (!mode) return;
    const badges = document.querySelectorAll('.js-mode-badge');
    badges.forEach((badge) => {
      badge.classList.remove('mode-demo', 'mode-sandbox', 'mode-live');
      badge.classList.add(`mode-${mode.tone || 'demo'}`);
      const text = badge.querySelector('.mode-text');
      if (text) text.textContent = mode.badge || mode.short || '';
      badge.title = mode.demo
        ? 'No Vibed API key configured — every payment, card and webhook is simulated locally. No real funds.'
        : (mode.badge || '');
    });
  }

  /* ---------- polling ---------- */

  function startPolling(fn, intervalMs) {
    let stopped = false;
    const tick = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      try { await fn(); } catch (_) { /* transient network errors are ignored */ }
    };
    const timer = setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') tick();
    });
    return () => { stopped = true; clearInterval(timer); };
  }

  window.ChipInUI = {
    el, usd, ICONS,
    renewalInfo, timeLabel, relativeTime,
    splitStatus, eventMeta,
    toast, copyText,
    renderFeed, renderModeBadge, startPolling,
  };
})();
