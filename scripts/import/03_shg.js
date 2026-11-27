'use strict';

const path = require('path');
const pool = require('../../src/config/db');
const { streamDump } = require('./lib/sqlDumpParser');
const { BatchInserter } = require('./lib/batchInsert');

const DATA_DIR = path.resolve(__dirname, '../../../');

function toDateOrNull(v) {
  return v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
}

// vo_code/vo_name/clf_code/clf_name are taken directly from the shgs dump's own
// columns and stored as-is on the shg row — no cross-referencing against separate
// clf/vo tables. Those tables are no longer used anywhere in the app.
async function main() {
  await pool.query('TRUNCATE TABLE shg');
  const inserter = new BatchInserter(pool, 'shg', [
    'shg_code',
    'shg_id',
    'shg_name',
    'vo_code',
    'vo_name',
    'clf_code',
    'clf_name',
    'district_id',
    'block_id',
    'panchayat_id',
    'village_id',
    'member_count',
    'formation_date',
    'category',
  ]);

  const start = Date.now();
  const { rowCount } = await streamDump(path.join(DATA_DIR, 'shgs_202607271311.sql'), async (row) => {
    if (!row.shg_code) return; // skip malformed rows without a primary key
    await inserter.add([
      row.shg_code,
      row.shg_id || null,
      row.shg_name,
      row.vo_code || null,
      row.vo_name || null,
      row.clf_code || null,
      row.clf_name || null,
      row.district_id || null,
      row.block_id || null,
      row.panchayat_id || null,
      row.village_id || null,
      row.member_count || null,
      toDateOrNull(row.formation_date),
      row.category || null,
    ]);
  });
  await inserter.flush();
  const secs = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`shg: parsed ${rowCount}, inserted ${inserter.total} in ${secs}s`);
}

if (require.main === module) {
  main()
    .then(() => {
      console.log('03_shg done');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { main };
