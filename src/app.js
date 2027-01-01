'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { loadDb, saveDb } = require('./store');
const { ChipInService, ChipInError, VibedApiError } = require('./service');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SPLIT_ID_RE = /^[a-zA-Z0-9_-]{2,48}$/;

function createChipInServer({ dataDir, apiKey = '', webhookSecret = '', seed = true, publicBaseUrl = '' } = {}) {
  if (!dataDir) throw new Error('createChipInServer needs a dataDir');

  const dbFile = path.join(dataDir, 'db.json');
  const db = loadDb(dbFile);
  const persist = () => saveDb(dbFile, db);

  const cleanKey = String(apiKey || '').trim();
  const mode = cleanKey ? (cleanKey.startsWith('vbd_test_') ? 'vibed_sandbox' : 'vibed_live') : 'demo';
  const secret = String(webhookSecret || '').trim() || crypto.randomBytes(32).toString('hex');

  const service = new ChipInService({ db, persist, mode, apiKey: cleanKey, webhookSecret: secret });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  /* ---- Webhook endpoint: raw body, before the JSON parser ---- */
  app.post('/webhooks/vibed', express.raw({ type: () => true, limit: '256kb' }), async (req, res) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const signature = req.get('X-Vibed-Signature') || '';
      const result = await service.handleWebhook(raw, signature);
      res.status(result.status).json(result.body);
    } catch (err) {
      console.error('[chipin] webhook handler error:', err);
      res.status(500).json({ error: 'INTERNAL' });
    }
  });

  app.use(express.json({ limit: '64kb' }));

  /* ---- API ---- */
  const wrap = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((err) => {
      if (err instanceof ChipInError) {
        res.status(err.status).json({ error: err.code, message: err.message });
      } else if (err instanceof VibedApiError) {
        res.status(err.status && err.status >= 400 && err.status < 600 ? err.status : 502).json({ error: err.code, message: err.message });
      } else {
        console.error('[chipin] api error:', err);
        res.status(500).json({ error: 'INTERNAL', message: 'Something went wrong on our side.' });
      }
    });
  };

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'chipin', mode: service.modeInfo, time: new Date().toISOString() });
  });

  app.get('/api/state', wrap(async (req, res) => {
    res.json(service.state());
  }));

  app.post('/api/splits', wrap(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const split = service.createSplit(body);
    res.status(201).json({ mode: service.modeInfo, split: service.serializeSplit(split), events: [] });
  }));

  app.get('/api/splits/:id', wrap(async (req, res) => {
    if (!SPLIT_ID_RE.test(req.params.id)) throw new ChipInError(404, 'SPLIT_NOT_FOUND', 'That split does not exist.');
    res.json(service.detail(req.params.id));
  }));

  app.post('/api/splits/:id/simulate-payment', wrap(async (req, res) => {
    const seat = req.body ? req.body.seat : undefined;
    const split = await service.simulateSeatPayment(req.params.id, seat);
    res.json({ mode: service.modeInfo, split: service.serializeSplit(split), events: service.splitEvents(split.id) });
  }));

  app.post('/api/splits/:id/simulate-renewal', wrap(async (req, res) => {
    const split = await service.simulateRenewal(req.params.id);
    res.json({ mode: service.modeInfo, split: service.serializeSplit(split), events: service.splitEvents(split.id) });
  }));

  app.post('/api/splits/:id/freeze', wrap(async (req, res) => {
    const freeze = req.body && typeof req.body.freeze === 'boolean' ? req.body.freeze : true;
    const split = await service.setFrozen(req.params.id, freeze);
    res.json({ mode: service.modeInfo, split: service.serializeSplit(split), events: service.splitEvents(split.id) });
  }));

  app.post('/api/splits/:id/seats/:seat/pay', wrap(async (req, res) => {
    const { split, payment } = await service.createSeatPayment(req.params.id, req.params.seat);
    res.json({ mode: service.modeInfo, split: service.serializeSplit(split), events: service.splitEvents(split.id), payment });
  }));

  app.post('/api/payments/:id/sandbox-pay', wrap(async (req, res) => {
    const result = await service.sandboxPayPayment(req.params.id);
    res.json({ mode: service.modeInfo, ok: true, result });
  }));

  app.get('/api/events', wrap(async (req, res) => {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    res.json({ mode: service.modeInfo, events: service.recentEvents(limit) });
  }));

  /* ---- Pages ---- */
  const staticOpts = {
    etag: true,
    lastModified: true,
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
  };
  app.use(express.static(PUBLIC_DIR, staticOpts));

  app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

  app.get('/split/:id', (req, res) => {
    if (!SPLIT_ID_RE.test(req.params.id)) return res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'));
    return res.sendFile(path.join(PUBLIC_DIR, 'split.html'));
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: 'No such API route.' }));

  app.use((req, res) => res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html')));

  /* ---- Readiness: set the self URL, then seed once on a fresh database ---- */
  async function ready(selfBaseUrl) {
    if (selfBaseUrl) service.selfBaseUrl = selfBaseUrl;
    else if (publicBaseUrl) service.selfBaseUrl = publicBaseUrl;
    if (seed && !db.seeded) {
      await service.seed();
    }
  }

  return { app, service, db, persist, ready };
}

module.exports = { createChipInServer };
