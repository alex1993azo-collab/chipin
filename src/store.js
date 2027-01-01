'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * Tiny persistence layer: one JSON document on disk, written atomically
 * (temp file + rename) after every mutation. No native modules, no build step,
 * well under the 512 MB RAM / 2 GB disk of a free instance.
 */

function emptyDb() {
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    seeded: false,
    splits: [],
    cards: {},
    payments: {},
    events: [],
    processedEvents: {},
  };
}

function loadDb(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    const db = Object.assign(emptyDb(), parsed);
    db.createdAt = parsed.createdAt || db.createdAt;
    if (!Array.isArray(db.splits)) db.splits = [];
    if (!db.cards || typeof db.cards !== 'object') db.cards = {};
    if (!db.payments || typeof db.payments !== 'object') db.payments = {};
    if (!Array.isArray(db.events)) db.events = [];
    if (!db.processedEvents || typeof db.processedEvents !== 'object') db.processedEvents = {};
    return db;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('[chipin] data file unreadable, starting fresh:', err.message);
    }
    return emptyDb();
  }
}

function saveDb(file, db) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, file);
}

module.exports = { emptyDb, loadDb, saveDb };
