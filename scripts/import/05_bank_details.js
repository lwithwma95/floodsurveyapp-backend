'use strict';

const path = require('path');
const pool = require('../../src/config/db');
const { streamCsv } = require('./lib/csvParser');
const { BatchInserter } = require('./lib/batchInsert');

const DATA_DIR = path.resolve(__dirname, '../../../');

async function main() {
  await pool.query('TRUNCATE TABLE bank_details');

  const inserter = new BatchInserter(
    pool,
    'bank_details',
    ['id', 'member_code', 'bank_name', 'branch', 'account_no', 'ifsc'],
    { batchSize: 2000, ignore: false }
  );

  const start = Date.now();
  let id = 0;
  let seen = 0;
  let skipped = 0;
  let placeholderOnly = 0; // rows where every bank field is the "-" placeholder
  let noBranch = 0; // rows whose branch is the "-" placeholder

  const { rowCount } = await streamCsv(path.join(DATA_DIR, 'bank_details.csv'), async (row) => {
    seen++;
    const memberCode = row.member_code;
    if (!memberCode) {
      skipped++;
      return;
    }
    const bankName = row.bank_name || '';
    const branch = row.branch_name || '';
    const accountNo = row.account_number_default || '';
    const ifsc = row.ifsc || '';
    if (bankName === '-' && accountNo === '-' && ifsc === '-') placeholderOnly++;
    if (branch === '-') noBranch++;

    await inserter.add([++id, memberCode, bankName, branch, accountNo, ifsc]);

    if (seen % 100000 === 0) {
      console.log(`... ${seen} parsed (${((Date.now() - start) / 1000).toFixed(0)}s)`);
    }
  });

  await inserter.flush();
  const secs = ((Date.now() - start) / 1000).toFixed(1);
  console.log(
    `bank_details: parsed ${rowCount}, inserted ${inserter.total}, ` +
      `skipped ${skipped} (no member_code), ${placeholderOnly} with only "-" bank fields, ` +
      `${noBranch} with "-" branch, in ${secs}s`
  );
}

if (require.main === module) {
  main()
    .then(() => {
      console.log('05_bank_details done');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { main };
