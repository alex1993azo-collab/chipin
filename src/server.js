'use strict';

const path = require('node:path');
const { createChipInServer } = require('./app');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

async function main() {
  const chipin = createChipInServer({
    dataDir: DATA_DIR,
    apiKey: process.env.VIBED_API_KEY,
    webhookSecret: process.env.VIBED_WEBHOOK_SECRET,
    publicBaseUrl: process.env.APP_BASE_URL,
    seed: true,
  });

  const server = chipin.app.listen(PORT, HOST, async () => {
    const selfBaseUrl = `http://127.0.0.1:${PORT}`;
    console.log(`[chipin] listening on http://${HOST}:${PORT} · mode=${chipin.service.mode}`);
    try {
      await chipin.ready(selfBaseUrl);
      console.log('[chipin] ready');
    } catch (err) {
      console.error('[chipin] startup seed failed:', err);
    }
  });

  server.on('error', (err) => {
    console.error('[chipin] server error:', err);
    process.exit(1);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('[chipin] fatal:', err);
  process.exit(1);
});
