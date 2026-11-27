'use strict';

const path = require('path');
const pool = require('../../src/config/db');
const { streamDump } = require('./lib/sqlDumpParser');
const { BatchInserter } = require('./lib/batchInsert');

const DATA_DIR = path.resolve(__dirname, '../../../');

function toDateOrNull(v) {
  return v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
}

async function main() {
  await pool.query('TRUNCATE TABLE members');
  const inserter = new BatchInserter(
    pool,
    'members',
    [
      'member_code',
      'member_id',
      'member_name',
      'gender',
      'father_husband',
      'relation_name',
      'dob',
      'phone_no',
      'designation',
      'bank_name',
      'account_no',
      'social_category',
      'address_line1',
      'shg_code',
      'district_id',
      'block_id',
      'panchayat_id',
      'village_id',
    ],
    { batchSize: 2000 }
  );

  const start = Date.now();
  let skipped = 0;
  let seen = 0;
  const { rowCount } = await streamDump(path.join(DATA_DIR, 'members_202607271306.sql'), async (row) => {
    if (!row.member_code) {
      skipped++;
      return;
    }
    seen++;
    await inserter.add([
      row.member_code,
      row.member_id || null,
      row.member_name,
      row.gender || null,
      row.father_husband || null,
      row.relation_name || null,
      toDateOrNull(row.dob),
      row.phone_no || null,
      row.designation || null,
      row.bank_name || null,
      row.account_no || null,
      row.social_category || null,
      row.address_line1 || null,
      row.shg_code || null,
      row.district_id || null,
      row.block_id || null,
      row.panchayat_id || null,
      row.village_id || null,
    ]);
    if (seen % 200000 === 0) {
      console.log(`... ${seen} processed so far (${((Date.now() - start) / 1000).toFixed(0)}s)`);
    }
  });
  await inserter.flush();
  const secs = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`members: parsed ${rowCount}, inserted ${inserter.total}, skipped ${skipped} in ${secs}s`);
}

if (require.main === module) {
  main()
    .then(() => {
      console.log('04_members done');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { main };
