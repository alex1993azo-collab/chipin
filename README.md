# ChipIn — One subscription. Everyone chips in.

**Live app:** https://chipin-80016d.apps.deployvera.com · **Source:** https://github.com/alex1993azo-collab/chipin

> Split one online subscription between friends. Everyone pays their seat share in **USDC on Solana**, and a **Vibed white-label virtual card** is issued and topped up for exactly the bill — with every event landing on a **signed (HMAC-SHA256) webhook ledger**.

Built for **Vibed Hackathon** — White-label Cards API · USDC on Solana.

![ChipIn home](screenshots/desktop-home.png)

## What it does

- **Create a split** — subscription name, monthly total in USDC, seat count (2–12) and next renewal date. Seat shares are computed in integer cents, so nobody overpays by a rounding error (e.g. `$15.99 / 4` → `$4.00, $4.00, $4.00, $3.99`). In Sandbox Demo Mode a seat needs at least $0.50; in Vibed API mode it needs at least **$5.00** (Vibed's minimum for `POST /payments` and card top-ups) — `POST /api/splits` answers `400 SEAT_BELOW_MIN` below that.
- **Share one link** — `/split/:id` is public and needs no signup. Each unpaid seat also gets its own **USDC on Solana payment link** pinned to the exact share amount.
- **Pay seats** — the pot fills up on a live progress bar. In Sandbox Demo Mode one tap sends a real, HMAC-signed `payment.completed` webhook through the server's own `POST /webhooks/vibed` endpoint.
- **Card issued automatically at 100%** — a Vibed white-label **online** virtual card is created and topped up for the exact bill. The card is shown as a realistic virtual card (masked by default; demo details can be revealed).
- **Renewal charge & freeze** — one tap simulates the merchant charging the card (`card.transaction`), and the card can be frozen / unfrozen (`card.frozen` / `card.unfrozen`).
- **Live signed ledger** — every event is listed with its type, human summary, `X-Vibed-Signature` prefix and a **✓ HMAC verified** badge. Expand any row to read the raw signed payload.
- **Zero-build, tiny footprint** — Node.js 20/22 + Express + a single atomically written JSON document. No WebSockets (polling instead), no native modules, no external CSS/JS. Runs comfortably in 0.5 vCPU / 512 MB RAM.

| Split funded — card live | Renewal paid by card |
| --- | --- |
| ![Funded split](screenshots/desktop-split-funded.png) | ![Renewal paid](screenshots/desktop-split-renewal.png) |

| Mobile home | Mobile split |
| --- | --- |
| <img src="screenshots/mobile-home.png" width="300" alt="Mobile home"> | <img src="screenshots/mobile-split.png" width="300" alt="Mobile split"> |

## How it works

```text
            ┌──────────────────────────── ChipIn server ────────────────────────────┐
            │                                                                       │
 Friend ──► │  POST /api/splits/:id/simulate-payment  (Sandbox Demo Mode)           │
            │        │                                                              │
            │        ▼                                                              │
            │  DemoVibed  ──►  signed JSON event  ──►  POST /webhooks/vibed          │
            │                                         (HMAC-SHA256, X-Vibed-Signature)│
            │                                              │ verify + idempotency    │
            │                                              ▼                        │
            │                                         ledger apply ──► db.json      │
            │                                              │                        │
            │              100% funded?  ──► card.issued ──┴──► topup.completed      │
            │                                                                       │
            │  POST /api/splits/:id/simulate-renewal ──► card.transaction           │
            │  POST /api/splits/:id/freeze           ──► card.frozen / card.unfrozen│
            └───────────────────────────────────────────────────────────────────────┘
```

The demo issuer never mutates the ledger directly. It signs a Vibed-shaped event with the webhook secret and delivers it over HTTP to `/webhooks/vibed`; only the webhook handler — after verifying the signature with `crypto.timingSafeEqual` and de-duplicating on the event id — touches splits, cards and the feed. That is the same path a real Vibed webhook takes in production.

## Sandbox Demo Mode — no real funds

No `VIBED_API_KEY` has been issued for this build yet, so ChipIn runs in **Sandbox Demo Mode**, clearly badged **“Sandbox Demo Mode — no real funds”** in the header on every page:

- Card ids are `pp_test_…`; card number/CVV/expiry are dummies (`4242 4242 4242 4242`, `12/29`, `123`).
- Seat “USDC payment links” are illustrative Solana Pay-style URIs prefixed `DEMO` and carry a `no real funds` memo.
- Every payment, card issue, top-up, merchant charge and freeze is **simulated locally** by `src/demo-vibed.js`, then delivered as a really signed webhook to `/webhooks/vibed`.
- The webhook secret is generated randomly at boot when `VIBED_WEBHOOK_SECRET` is not set, so signatures are genuine HMAC-SHA256 for that process.
- Three splits are pre-seeded on first boot so a visitor can try everything in seconds (in Sandbox Demo Mode; with a Vibed key configured they start with every seat unpaid — see “Going live”): **Netflix Premium** ($15.99 · 4 seats · 2/4 paid), **ChatGPT Team** ($100.00 · 4 seats · fully funded, card loaded with $100, ready for *Simulate renewal charge*), and **Spotify Family** ($19.99 · 6 seats · 1/6 paid).

## Vibed Cards API integration

`src/vibed-client.js` is the server-side client for `https://vibed.cards/api/v1` (`Authorization: Bearer $VIBED_API_KEY`, `Idempotency-Key` on every POST). The key never reaches the browser.

| App action | Vibed endpoint | Notes |
| --- | --- | --- |
| Issue the virtual card | `POST /cards` with `type: "online"` | Online card: no phone, no activation wait; ids `pp_test_…` in sandbox |
| Top up for the exact bill | `POST /cards/{id}/topup` | Card gets the full amount; top-up price is taken from the API balance |
| Read card state | `GET /cards/{id}` | Status, last 4, balance, `frozen` |
| Freeze / unfreeze | `POST /cards/{id}/freeze` · `POST /cards/{id}/unfreeze` | Freeze blocks new payments |
| Seat payment link (API mode) | `POST /payments` | USDC on Solana checkout: `type: "card"` (card_type `online`) for the first payment, `type: "topup"` with `card_id` afterwards |
| Payment status (API mode) | `GET /payments/{id}` | Status polling fallback for the webhook |
| Sandbox helpers (test key only) | `POST /sandbox/payments/{id}/pay` · `POST /sandbox/cards/{id}/transactions` | Used by the “Sandbox: mark as paid” button and sandbox renewal charge |
| Webhook inbox | `POST /webhooks/vibed` | Raw body, `X-Vibed-Signature` = hex HMAC-SHA256 with `VIBED_WEBHOOK_SECRET` |

Handled webhook events: `payment.completed`, `payment.failed`, `payment.expired`, `payment.underpaid`, `card.issued`, `card.failed`, `card.transaction`, `card.otp`, `topup.completed`, `topup.failed`, `balance.low`, `test.ping`, plus app-level `card.frozen` / `card.unfrozen` in demo mode.

Signature verification (`src/signature.js`):

```js
const expected = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
// timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'))
```

A missing, malformed or wrong signature is rejected with `401 INVALID_SIGNATURE` before the body is parsed or any state changes. Replaying an already-processed event id answers `{ ok: true, duplicate: true }` and changes nothing.

## Going live with a Vibed key

1. Once Vibed issues your sandbox key (`vbd_test_…`), save your webhook URL in the Vibed dashboard: `https://<your-app>.apps.deployvera.com/webhooks/vibed`. Vibed shows the signing secret once.
2. Set the environment variables below on your host (and redeploy).
3. In **Vibed sandbox** mode the badge switches to “Vibed Sandbox (vbd_test_ key) — no real funds”: each seat’s **Pay with USDC** button creates a real checkout link through `POST /payments`; a signed `payment.completed` webhook marks the seat paid. The **Sandbox: mark as paid** button calls `POST /sandbox/payments/{id}/pay` to shortcut the same flow.
4. A live key (`vbd_live_…`) works with the same code: swap the key, nothing else changes. Live card details are never sent to the browser — only last 4 and expiry, and only once Vibed confirms the card.
5. **Rules that apply once a key is set (API mode):**
   - Every seat must be at least **$5.00** — Vibed's minimum for a USDC payment link (`POST /payments`) and a card top-up. `POST /api/splits` refuses smaller shares with `400 SEAT_BELOW_MIN` and tells you the total needed for the seat count you picked; creating a seat payment link for a split that is still below that floor (for example a seeded sample split) is refused locally with the same error instead of calling Vibed.
   - On a fresh database in API mode the three sample splits are still created, but with **every seat unpaid and no events**: the demo payment history is only replayed in Sandbox Demo Mode, because in API mode real signed `payment.completed` webhooks write the ledger.

Real API prices (from `GET /pricing`, November 2026 docs): issuing a card $20.10 once, top-up = amount + 3 %, no monthly fee; the `online` card has its own price list (`online_card` in `/pricing`: $10.05 issue, 3.8 % + $0.10 top-up, minimum $5). Those Vibed fees are not part of the demo simulation — in Sandbox Demo Mode the card is topped up with exactly the subscription amount and nothing is charged.

**Honest status:** the demo path (no key) is exercised end-to-end by the automated tests, and the Vibed API branch now has offline tests as well (a fake `vbd_test_`-shaped key with a stubbed transport: seeding on an empty disk, the $5.00 seat floor, and the exact `POST /payments` request). That branch is written against the published OpenAPI spec and docs and has still not been exercised against a real Vibed key because no key has been issued for this project.

## Run locally

Requires Node.js 20 or 22.

```bash
npm install
npm start
# → http://localhost:3000
```

No environment variables are required for Sandbox Demo Mode. Data is written to `./data/db.json`.

```bash
npm test
# 14 tests: seeding, validation, exact cent shares, seat payments → card + top-up,
# freeze/unfreeze, renewal charge, webhook signature rejection, replay idempotency, restart persistence,
# plus API mode with a fake vbd_test_ key: seed on an empty disk, $5.00 seat floor, POST /payments body
```

An optional browser end-to-end run (Playwright, desktop + mobile, 43 checks, saves `screenshots/*.png`) lives in `test/ui.e2e.js`:

```bash
node test/ui.e2e.js
```

## Docker

```bash
docker build -t chipin .
docker run --rm -p 3000:3000 -v chipin-data:/app/data chipin
```

The image listens on `0.0.0.0:$PORT` (default 3000) and runs as the non-root `node` user. State lives in `/app/data` — mount a volume to keep it across restarts; on hosts with an ephemeral disk the database simply re-seeds on boot.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | no | HTTP port (default `3000`); the server binds `0.0.0.0` |
| `VIBED_API_KEY` | no | Vibed Cards API key (`vbd_test_…` or `vbd_live_…`). Unset → Sandbox Demo Mode |
| `VIBED_WEBHOOK_SECRET` | when a key is set | Webhook signing secret from the Vibed dashboard. Unset in demo mode → random per-boot secret |
| `DATA_DIR` | no | Directory for `db.json` (default `./data`) |
| `APP_BASE_URL` | no | Public base URL (only used as a fallback for the demo self-dispatch URL when the internal `127.0.0.1` URL is unavailable) |

Copy `.env.example` to `.env` if you prefer a file (the app reads plain environment variables; export them or use your host’s env panel).

## HTTP API

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Status + active mode badge |
| `GET` | `/api/state` | Home page data: splits summary, latest events, stats |
| `POST` | `/api/splits` | Create a split `{ title, totalUsd, seats, renewalDate }` |
| `GET` | `/api/splits/:id` | Split detail + its events |
| `POST` | `/api/splits/:id/simulate-payment` | Demo: pay one seat `{ seat? }` → signed `payment.completed`; auto-issues + tops up the card at 100 % |
| `POST` | `/api/splits/:id/simulate-renewal` | Demo: merchant charges the card → signed `card.transaction` |
| `POST` | `/api/splits/:id/freeze` | Freeze/unfreeze `{ freeze: true\|false }` |
| `POST` | `/api/splits/:id/seats/:seat/pay` | API mode: create a Vibed USDC payment link for one seat |
| `POST` | `/api/payments/:id/sandbox-pay` | Vibed sandbox only: mark a payment link as paid via `/sandbox/payments/{id}/pay` |
| `GET` | `/api/events` | Latest signed events (`?limit=`) |
| `POST` | `/webhooks/vibed` | Vibed webhook inbox (raw body + `X-Vibed-Signature`) |
| `GET` | `/` · `/split/:id` | Web app pages |

Errors are JSON `{ error: CODE, message }` with proper status codes (`400`, `401`, `404`, `409`, `429`-style limits via `409 SPLIT_LIMIT_REACHED`).

## Data model

One JSON document (`db.json`), written atomically (temp file + rename) after every mutation:

- `splits[]` — `{ id, title, icon, theme, totalCents, seats, renewalDate, status, seatPayments[], cardId, renewalCharge, version, updatedAt }`
- `cards{}` — card state keyed by Vibed card id: `{ id, splitId, last4, expiry, balanceCents, frozen, status, type, demo }` (demo cards also carry dummy number/CVV)
- `payments{}` — pending seat payment links in API mode (payment id → split, seat, amount)
- `events[]` — newest first, capped at 500: `{ id, type, createdAt, receivedAt, splitId, summary, payload (raw signed body), signature, verified, source }`
- `processedEvents{}` — event ids already applied (idempotency, pruned to 2,500)

The frontend polls `/api/state` (4 s) and `/api/splits/:id` (2.5 s) and re-renders only when the split version or event list changes. No WebSockets are used, so it works on hosting plans that block them.

## Security & privacy

- No secrets in the repository; the API key and webhook secret come only from environment variables and are used server-side.
- HMAC verification with constant-time comparison; rejection happens before parsing; unverifiable events never touch the ledger.
- Idempotent webhook processing by event id.
- Input validation and strict length limits on titles, totals, seats, dates and webhook bodies (256 KB cap).
- No accounts, no cookies, no tracking, no personal data and no third-party scripts. Card details are masked by default; real (non-demo) card numbers/CVVs are never sent to the browser.
- HTML is built with DOM APIs and `textContent`; user input is never interpolated into markup.

## Project structure

```text
chipin/
├── src/
│   ├── server.js        entry point — binds 0.0.0.0:$PORT, seeds on first boot
│   ├── app.js           Express app, routes, raw-body webhook endpoint
│   ├── service.js       ledger rules, event application, card fulfilment, validation
│   ├── vibed-client.js  Vibed Cards API client (POST /cards, /topup, /payments, /freeze, …)
│   ├── demo-vibed.js    Sandbox Demo Mode issuer: signs + delivers webhooks to itself
│   ├── signature.js     HMAC-SHA256 sign / timing-safe verify
│   ├── money.js         integer-cent money + exact seat shares
│   └── store.js         atomic JSON persistence
├── public/
│   ├── index.html · split.html · 404.html
│   ├── styles.css       dark fintech UI (mobile-first)
│   ├── ui.js · app.js · split.js
│   └── favicon.svg
├── test/
│   ├── api.test.js      node:test API + webhook security suite
│   └── ui.e2e.js        Playwright desktop + mobile flow (optional)
├── screenshots/         generated by the e2e run
├── Dockerfile · .dockerignore · .env.example · .gitignore
├── LICENSE (MIT) · README.md
└── package.json
```

## License

[MIT](LICENSE)
