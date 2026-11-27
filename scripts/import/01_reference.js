'use strict';

const path = require('path');
const pool = require('../../src/config/db');
const { streamDump } = require('./lib/sqlDumpParser');
const { BatchInserter } = require('./lib/batchInsert');

const DATA_DIR = path.resolve(__dirname, '../../../');

async function importDistricts() {
  await pool.query('TRUNCATE TABLE districts');
  const inserter = new BatchInserter(pool, 'districts', ['district_id', 'state_id', 'district_name', 'district_lgd']);
  const { rowCount } = await streamDump(path.join(DATA_DIR, 'districts_202607271305.sql'), async (row) => {
    await inserter.add([row.district_id, row.state_id, row.district_name, row.district_lgd]);
  });
  await inserter.flush();
  console.log(`districts: parsed ${rowCount}, inserted ${inserter.total}`);
}

async function importBlocks() {
  await pool.query('TRUNCATE TABLE blocks');
  const inserter = new BatchInserter(pool, 'blocks', ['block_id', 'district_id', 'block_name', 'block_lgd']);
  const { rowCount } = await streamDump(path.join(DATA_DIR, 'blocks_202607271305.sql'), async (row) => {
    await inserter.add([row.block_id, row.district_id, row.block_name, row.block_lgd]);
  });
  await inserter.flush();
  console.log(`blocks: parsed ${rowCount}, inserted ${inserter.total}`);
}

async function importPanchayats() {
  await pool.query('TRUNCATE TABLE panchayats');
  const inserter = new BatchInserter(pool, 'panchayats', [
    'panchayat_id',
    'block_id',
    'district_id',
    'panchayat_name',
    'panchayat_lgd',
  ]);
  const { rowCount } = await streamDump(path.join(DATA_DIR, 'panchayats_202607271312.sql'), async (row) => {
    await inserter.add([row.panchayat_id, row.block_id, row.district_id, row.panchayat_name, row.panchayat_lgd]);
  });
  await inserter.flush();
  console.log(`panchayats: parsed ${rowCount}, inserted ${inserter.total}`);
}

async function importVillages() {
  await pool.query('TRUNCATE TABLE villages');
  const inserter = new BatchInserter(pool, 'villages', [
    'village_id',
    'panchayat_id',
    'block_id',
    'district_id',
    'village_name',
    'village_lgd',
  ]);
  const { rowCount } = await streamDump(path.join(DATA_DIR, 'villages_202607271312.sql'), async (row) => {
    await inserter.add([row.village_id, row.panchayat_id, row.block_id, row.district_id, row.village_name, row.village_lgd]);
  });
  await inserter.flush();
  console.log(`villages: parsed ${rowCount}, inserted ${inserter.total}`);
}

async function main() {
  await importDistricts();
  await importBlocks();
  await importPanchayats();
  await importVillages();
}

if (require.main === module) {
  main()
    .then(() => {
      console.log('01_reference done');
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { importDistricts, importBlocks, importPanchayats, importVillages };
