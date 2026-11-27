'use strict';

const pool = require('./db');

/**
 * Which of the `members` covering indexes actually exist right now.
 *
 * FORCE INDEX naming a missing index is a hard error, not a hint MySQL can
 * ignore — the whole query dies with ER_KEY_DOES_NOT_EXITS. Two separate
 * incidents have come from that:
 *
 *   1. A migration interrupted midway (DDL is not transactional) left district
 *      and block indexes built but not the GP one, so /records 500'd on the GP
 *      level only — which looked like a routing bug rather than a schema one.
 *
 *   2. A dump restored from the live server brought back
 *      idx_members_district_flood but NOT idx_members_block_flood, so
 *      /api/dashboard/flood-impact 500'd for block admins and cadres while
 *      state and district admins kept working.
 *
 * Both times the split — some roles fine, some broken — is what made it hard to
 * read. Checking first means a database whose indexes are missing or only
 * partly present degrades to a slow-but-correct query instead of an outage.
 *
 * Cached for a few minutes so the check costs nothing per request, and so the
 * hint starts being used on its own once the index finally lands — no restart
 * needed.
 *
 * This lives in config/ rather than inside a route because both
 * records.routes.js and dashboard.routes.js need it; keeping one copy stops the
 * two drifting apart (dashboard.routes.js originally had no check at all).
 */
const INDEX_CACHE_TTL_MS = 5 * 60 * 1000;

const TRACKED = [
  'idx_members_district_flood',
  'idx_members_block_flood',
  'idx_members_panchayat_flood',
];

let indexCache = { names: null, checkedAt: 0 };

async function availableIndexes() {
  if (indexCache.names && Date.now() - indexCache.checkedAt < INDEX_CACHE_TTL_MS) {
    return indexCache.names;
  }
  const [rows] = await pool.query(
    `SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members'
        AND INDEX_NAME IN (?)`,
    [TRACKED]
  );
  indexCache = {
    names: new Set(rows.map((r) => r.INDEX_NAME)),
    checkedAt: Date.now(),
  };
  return indexCache.names;
}

/** `FORCE INDEX (name)` when that index exists, otherwise an empty string. */
async function indexHint(name) {
  const names = await availableIndexes();
  return names.has(name) ? `FORCE INDEX (${name})` : '';
}

module.exports = { availableIndexes, indexHint, TRACKED };
