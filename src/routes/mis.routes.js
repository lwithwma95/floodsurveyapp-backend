'use strict';

/**
 * MIS — the /mis screen's geography drilldown and its maintenance writes.
 *
 * Read side is one endpoint per level, mirroring the drilldown the UI performs:
 *   districts -> blocks -> panchayats (GP) -> villages -> SHGs -> members
 *
 * Every list except members carries a "Total No of SHG" and "Total No. of
 * Members" count. Those counts are the expensive part of this file and the
 * shape of each query is deliberate — see COUNT STRATEGY below.
 *
 * Kept separate from records.routes.js on purpose: that file answers "who was
 * flood-affected and what did they lose", filtering on flood_affected
 * throughout. MIS answers "what geography and membership exists", with no
 * flood filter at all. Sharing one router would mean every query there growing
 * a flag to say which of the two questions it is answering.
 */

const express = require('express');
const pool = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();

router.use(verifyToken);

/* ------------------------------------------------------------------ *
 * COUNT STRATEGY
 *
 * Two different shapes, each measured on the 3.86M-row members table:
 *
 *  - District/block level counts group members by their OWN district_id /
 *    block_id, which idx_members_district / idx_members_block serve directly.
 *
 *  - GP/village level counts cannot: the source import left panchayat_id and
 *    village_id NULL on a large share of members (~342k, 9%) while populating
 *    them on every SHG, and an SHG sits in exactly one GP/village. So those
 *    resolve through COALESCE(m.<col>, sh.<col>) — the same authoritative
 *    fallback lookup.routes.js and the full-export use. Counting that way with
 *    a correlated subquery per GP took 5.04s; grouping the block's members once
 *    and joining the result takes 0.19s, so these use a derived table and are
 *    always bounded by the parent block.
 *
 *  - The SHG list inverts it again: a grouped subquery there scans all 3.86M
 *    members (7.93s) because nothing bounds it, while a correlated COUNT per
 *    SHG rides idx_members_shg and runs in 0.02s for a 431-SHG village.
 *
 * The district list is the one unavoidable slow query (~2.7s): counting members
 * per district means grouping the whole table however it is written. It is the
 * State Admin landing page only, loads 35 rows, and the client caches GETs.
 * ------------------------------------------------------------------ */

/**
 * A deliberate 4xx, as opposed to something that actually broke.
 *
 * `expose` is what the deployed errorHandler checks before letting an error's
 * own message reach the client — without it a validation failure comes back as
 * the generic "Request could not be processed." and the user cannot tell which
 * field was wrong. Anything thrown without this helper keeps the default
 * behaviour of being logged in full and reported generically, which is what an
 * unexpected failure should do.
 */
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

/** 403s a district/block admin reaching outside their own patch. */
function assertDistrictScope(user, districtId) {
  if (user.role === 'state_admin') return;
  if (String(user.district_id) !== String(districtId)) {
    throw httpError(403, 'Outside your assigned district');
  }
}

function assertBlockScope(user, blockId) {
  if (user.role === 'state_admin' || user.role === 'district_admin') return;
  if (String(user.block_id) !== String(blockId)) {
    throw httpError(403, 'Outside your assigned block');
  }
}

/**
 * Loads a block and checks the caller may see it. Every write below hangs its
 * geography off a parent row rather than trusting the ids the client posted:
 * the URL supplies them (/mis/:district/:block/:gp/:village/:shg), and a client
 * is free to edit a URL.
 */
async function loadBlock(user, blockId) {
  const [[row]] = await pool.query(
    'SELECT block_id, district_id, block_name FROM blocks WHERE block_id = ?',
    [blockId]
  );
  if (!row) throw httpError(404, 'Block not found');
  assertDistrictScope(user, row.district_id);
  assertBlockScope(user, row.block_id);
  return row;
}

async function loadPanchayat(user, panchayatId) {
  const [[row]] = await pool.query(
    'SELECT panchayat_id, block_id, district_id, panchayat_name FROM panchayats WHERE panchayat_id = ?',
    [panchayatId]
  );
  if (!row) throw httpError(404, 'GP not found');
  assertDistrictScope(user, row.district_id);
  assertBlockScope(user, row.block_id);
  return row;
}

async function loadVillage(user, villageId) {
  const [[row]] = await pool.query(
    'SELECT village_id, panchayat_id, block_id, district_id, village_name FROM villages WHERE village_id = ?',
    [villageId]
  );
  if (!row) throw httpError(404, 'Village not found');
  assertDistrictScope(user, row.district_id);
  assertBlockScope(user, row.block_id);
  return row;
}

async function loadShg(user, shgCode) {
  const [[row]] = await pool.query(
    `SELECT shg_code, shg_name, village_id, panchayat_id, block_id, district_id, formation_date
     FROM shg WHERE shg_code = ?`,
    [shgCode]
  );
  if (!row) throw httpError(404, 'SHG not found');
  if (row.district_id) assertDistrictScope(user, row.district_id);
  if (row.block_id) assertBlockScope(user, row.block_id);
  return row;
}

const trim = (v) => (v === undefined || v === null ? '' : String(v).trim());

/** '' -> null, so an untouched optional field stores NULL rather than ''. */
const orNull = (v) => {
  const s = trim(v);
  return s === '' ? null : s;
};

/** Rejects anything that isn't YYYY-MM-DD; the column is a DATE. */
function dateOrNull(v) {
  const s = trim(v);
  if (s === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw httpError(400, 'Date must be in YYYY-MM-DD format');
  }
  return s;
}

function required(fields) {
  for (const [name, value] of Object.entries(fields)) {
    if (trim(value) === '') throw httpError(400, `${name} is required`);
  }
}

/**
 * Column widths, checked here so an over-long value comes back as a 400 naming
 * the field instead of a 500 carrying a raw mysql ER_DATA_TOO_LONG. The ids are
 * externally-issued codes and are the narrowest columns in the schema
 * (block_id/panchayat_id are VARCHAR(10)), so this is easy to trip.
 */
const MAX = {
  block_id: 10, block_name: 150,
  panchayat_id: 10, panchayat_name: 150,
  village_id: 15, village_name: 200,
  shg_code: 20, shg_name: 255,
  member_code: 20, member_name: 150,
  guardian_name: 150, designation: 50, phone_no: 20, account_no: 50,
  // bank_details columns. bank_name is the narrower of the two places it is
  // written (members.bank_name is 150, bank_details.bank_name is 128), so the
  // tighter limit is the one enforced.
  bank_name: 128, ifsc: 128, branch: 255,
};

function checkLengths(fields) {
  for (const [column, value] of Object.entries(fields)) {
    const s = trim(value);
    if (s !== '' && MAX[column] && s.length > MAX[column]) {
      throw httpError(400, `${column.replace(/_/g, ' ')} must be ${MAX[column]} characters or fewer`);
    }
  }
}

/**
 * None of blocks/panchayats/villages/shg use an auto-increment key — the ids are
 * real LGD-style codes from the source data, so a new row must carry the code it
 * is known by everywhere else. That makes "is this code already taken" a check
 * this layer has to do explicitly.
 */
/**
 * Write a member's bank row to `bank_details`, which is where every other
 * screen reads bank / IFSC / branch from (see records.routes.js full-export).
 *
 * Upserted by hand rather than with ON DUPLICATE KEY: bank_details was bulk
 * imported from CSV with no primary or unique key at all — migration 021 added
 * only a plain index on member_code — so there is no constraint for the
 * database to detect a duplicate on. Without the explicit SELECT, editing a
 * member repeatedly would stack up one row per save and the LEFT JOIN in the
 * full-export would start fanning out that member's row.
 *
 * `branch` is NOT NULL DEFAULT '' (migration 020), hence '' rather than NULL.
 * Called with everything blank, this writes nothing and removes nothing — a
 * member simply has no bank row, which the export already handles.
 */
async function saveBankDetails(member_code, { bank_name, account_no, ifsc, branch }) {
  const values = {
    bank_name: orNull(bank_name),
    account_no: orNull(account_no),
    ifsc: orNull(ifsc),
    branch: trim(branch) || '',
  };
  const hasAny = values.bank_name || values.account_no || values.ifsc || values.branch;

  const [[existing]] = await pool.query(
    'SELECT id FROM bank_details WHERE member_code = ? ORDER BY id LIMIT 1',
    [member_code]
  );

  if (!hasAny) {
    // Nothing supplied: leave any existing row alone rather than silently
    // wiping bank details that were imported from the source data.
    return;
  }

  if (existing) {
    await pool.query(
      'UPDATE bank_details SET bank_name = ?, account_no = ?, ifsc = ?, branch = ? WHERE id = ?',
      [values.bank_name, values.account_no, values.ifsc, values.branch, existing.id]
    );
  } else {
    await pool.query(
      'INSERT INTO bank_details (member_code, bank_name, account_no, ifsc, branch) VALUES (?, ?, ?, ?, ?)',
      [member_code, values.bank_name, values.account_no, values.ifsc, values.branch]
    );
  }
}

async function assertUnused(table, column, value) {
  const [[row]] = await pool.query(
    `SELECT ${column} AS id FROM \`${table}\` WHERE ${column} = ? LIMIT 1`,
    [value]
  );
  if (row) throw httpError(409, `That code is already in use (${value})`);
}

/* ============================== READ ============================== */

/**
 * GET /api/mis/districts
 *
 * State Admin's landing level. A District Admin hitting this gets their own
 * district only rather than a 403, so the same client code can call it without
 * branching on role.
 */
router.get(
  '/districts',
  asyncHandler(async (req, res) => {
    const scoped = req.user.role !== 'state_admin';
    const [rows] = await pool.query(
      `SELECT d.district_id, d.district_name,
              COALESCE(sc.n, 0) AS shg_count,
              COALESCE(mc.n, 0) AS member_count
       FROM districts d
       LEFT JOIN (SELECT district_id, COUNT(*) n FROM shg     GROUP BY district_id) sc
              ON sc.district_id = d.district_id
       LEFT JOIN (SELECT district_id, COUNT(*) n FROM members GROUP BY district_id) mc
              ON mc.district_id = d.district_id
       ${scoped ? 'WHERE d.district_id = ?' : ''}
       ORDER BY d.district_name`,
      scoped ? [req.user.district_id] : []
    );
    res.json(rows);
  })
);

/** GET /api/mis/blocks?district_id= — District Admin's landing level. */
router.get(
  '/blocks',
  asyncHandler(async (req, res) => {
    const districtId = trim(req.query.district_id) || req.user.district_id;
    required({ district_id: districtId });
    assertDistrictScope(req.user, districtId);

    // A block admin sees only their own block, even inside their district.
    const blockScoped = req.user.role === 'block_admin' || req.user.role === 'cadre';
    const params = [districtId, districtId, districtId];
    if (blockScoped) params.push(req.user.block_id);

    const [rows] = await pool.query(
      `SELECT b.block_id, b.block_name,
              COALESCE(sc.n, 0) AS shg_count,
              COALESCE(mc.n, 0) AS member_count
       FROM blocks b
       LEFT JOIN (SELECT block_id, COUNT(*) n FROM shg     WHERE district_id = ? GROUP BY block_id) sc
              ON sc.block_id = b.block_id
       LEFT JOIN (SELECT block_id, COUNT(*) n FROM members WHERE district_id = ? GROUP BY block_id) mc
              ON mc.block_id = b.block_id
       WHERE b.district_id = ? ${blockScoped ? 'AND b.block_id = ?' : ''}
       ORDER BY b.block_name`,
      params
    );
    res.json(rows);
  })
);

/** GET /api/mis/panchayats?block_id= */
router.get(
  '/panchayats',
  asyncHandler(async (req, res) => {
    const blockId = trim(req.query.block_id) || req.user.block_id;
    required({ block_id: blockId });
    await loadBlock(req.user, blockId);

    const [rows] = await pool.query(
      `SELECT p.panchayat_id, p.panchayat_name,
              COALESCE(sc.n, 0) AS shg_count,
              COALESCE(mc.n, 0) AS member_count
       FROM panchayats p
       LEFT JOIN (SELECT panchayat_id, COUNT(*) n FROM shg WHERE block_id = ? GROUP BY panchayat_id) sc
              ON sc.panchayat_id = p.panchayat_id
       LEFT JOIN (SELECT COALESCE(m.panchayat_id, sh.panchayat_id) pid, COUNT(*) n
                  FROM members m LEFT JOIN shg sh ON sh.shg_code = m.shg_code
                  WHERE m.block_id = ? GROUP BY pid) mc
              ON mc.pid = p.panchayat_id
       WHERE p.block_id = ?
       ORDER BY p.panchayat_name`,
      [blockId, blockId, blockId]
    );
    res.json(rows);
  })
);

/** GET /api/mis/villages?panchayat_id= */
router.get(
  '/villages',
  asyncHandler(async (req, res) => {
    const panchayatId = trim(req.query.panchayat_id);
    required({ panchayat_id: panchayatId });
    const gp = await loadPanchayat(req.user, panchayatId);

    const [rows] = await pool.query(
      `SELECT v.village_id, v.village_name,
              COALESCE(sc.n, 0) AS shg_count,
              COALESCE(mc.n, 0) AS member_count
       FROM villages v
       LEFT JOIN (SELECT village_id, COUNT(*) n FROM shg WHERE panchayat_id = ? GROUP BY village_id) sc
              ON sc.village_id = v.village_id
       LEFT JOIN (SELECT COALESCE(m.village_id, sh.village_id) vid, COUNT(*) n
                  FROM members m LEFT JOIN shg sh ON sh.shg_code = m.shg_code
                  WHERE m.block_id = ? GROUP BY vid) mc
              ON mc.vid = v.village_id
       WHERE v.panchayat_id = ?
       ORDER BY v.village_name`,
      [panchayatId, gp.block_id, panchayatId]
    );
    res.json(rows);
  })
);

/** GET /api/mis/shgs?village_id= */
router.get(
  '/shgs',
  asyncHandler(async (req, res) => {
    const villageId = trim(req.query.village_id);
    required({ village_id: villageId });
    await loadVillage(req.user, villageId);

    const [rows] = await pool.query(
      `SELECT sh.shg_code, sh.shg_name, sh.formation_date,
              (SELECT COUNT(*) FROM members m WHERE m.shg_code = sh.shg_code) AS member_count
       FROM shg sh
       WHERE sh.village_id = ?
       ORDER BY sh.shg_name`,
      [villageId]
    );
    res.json(rows);
  })
);

/** GET /api/mis/members?shg_code= — the leaf level, no counts. */
router.get(
  '/members',
  asyncHandler(async (req, res) => {
    const shgCode = trim(req.query.shg_code);
    required({ shg_code: shgCode });
    await loadShg(req.user, shgCode);

    const [rows] = await pool.query(
      // Bank / IFSC / branch come from bank_details so the Edit form prefills
      // with what is actually stored there. bank_name falls back to the copy on
      // members for rows imported before bank_details had one, matching how the
      // full-export resolves it. LIMIT 1 in the subqueries because bank_details
      // has no unique key on member_code — a duplicate would otherwise turn the
      // scalar subquery into an error rather than just picking one.
      `SELECT m.member_code, m.member_name, m.relation_name AS guardian_name,
              m.designation, m.dob, m.phone_no, m.account_no,
              COALESCE(NULLIF((SELECT bd.bank_name FROM bank_details bd
                               WHERE bd.member_code = m.member_code ORDER BY bd.id LIMIT 1), '-'),
                       m.bank_name) AS bank_name,
              NULLIF((SELECT bd.ifsc FROM bank_details bd
                      WHERE bd.member_code = m.member_code ORDER BY bd.id LIMIT 1), '-') AS ifsc,
              NULLIF((SELECT bd.branch FROM bank_details bd
                      WHERE bd.member_code = m.member_code ORDER BY bd.id LIMIT 1), '-') AS branch
       FROM members m WHERE m.shg_code = ? ORDER BY m.member_name`,
      [shgCode]
    );
    res.json(rows);
  })
);

/**
 * GET /api/mis/breadcrumb?district_id=&block_id=&panchayat_id=&village_id=&shg_code=
 *
 * Names for whatever slice of the path is present. The drilldown URL carries
 * only ids, so a deep link like /mis/4008/40047/400299 has no names to show
 * until something resolves them — one call here beats five list calls whose
 * results the page would then have to search through.
 */
router.get(
  '/breadcrumb',
  asyncHandler(async (req, res) => {
    const out = {};
    const { district_id, block_id, panchayat_id, village_id, shg_code } = req.query;

    if (trim(district_id)) {
      assertDistrictScope(req.user, district_id);
      const [[d]] = await pool.query(
        'SELECT district_name FROM districts WHERE district_id = ?',
        [trim(district_id)]
      );
      out.district_name = d ? d.district_name : null;
    }
    if (trim(block_id)) out.block_name = (await loadBlock(req.user, trim(block_id))).block_name;
    if (trim(panchayat_id)) out.panchayat_name = (await loadPanchayat(req.user, trim(panchayat_id))).panchayat_name;
    if (trim(village_id)) out.village_name = (await loadVillage(req.user, trim(village_id))).village_name;
    if (trim(shg_code)) out.shg_name = (await loadShg(req.user, trim(shg_code))).shg_name;

    res.json(out);
  })
);

/* ============================== WRITE ============================= */

/**
 * POST /api/mis/blocks — State Admin only, per the spec. requireRole is the
 * gate rather than a scope check because creating a block is not an operation a
 * district admin has scoped down: it is simply not theirs.
 */
router.post(
  '/blocks',
  requireRole('state_admin'),
  asyncHandler(async (req, res) => {
    const block_id = trim(req.body.block_id);
    const block_name = trim(req.body.block_name);
    const district_id = trim(req.body.district_id);
    required({ 'Block code': block_id, 'Block name': block_name, district_id });
    checkLengths({ block_id, block_name });

    const [[d]] = await pool.query('SELECT district_id FROM districts WHERE district_id = ?', [district_id]);
    if (!d) return res.status(404).json({ error: 'District not found' });
    await assertUnused('blocks', 'block_id', block_id);

    await pool.query(
      'INSERT INTO blocks (block_id, district_id, block_name, block_lgd) VALUES (?, ?, ?, ?)',
      [block_id, district_id, block_name, orNull(req.body.block_lgd)]
    );
    res.status(201).json({ block_id, district_id, block_name });
  })
);

router.put(
  '/blocks/:block_id',
  requireRole('state_admin'),
  asyncHandler(async (req, res) => {
    await loadBlock(req.user, req.params.block_id);
    const block_name = trim(req.body.block_name);
    required({ 'Block name': block_name });
    checkLengths({ block_name });
    await pool.query('UPDATE blocks SET block_name = ? WHERE block_id = ?', [block_name, req.params.block_id]);
    res.json({ block_id: req.params.block_id, block_name });
  })
);

/** POST /api/mis/panchayats — district_id/block_id come from the parent block. */
router.post(
  '/panchayats',
  // Creating geography/membership is State Admin only — a District or Block
  // Admin may browse and correct existing rows but not add new ones. Enforced
  // here as well as hidden in the UI: the UI only decides what is offered.
  requireRole('state_admin'),
  asyncHandler(async (req, res) => {
    const panchayat_id = trim(req.body.panchayat_id);
    const panchayat_name = trim(req.body.panchayat_name);
    required({ 'GP code': panchayat_id, 'GP name': panchayat_name, block_id: req.body.block_id });
    checkLengths({ panchayat_id, panchayat_name });

    const block = await loadBlock(req.user, trim(req.body.block_id));
    await assertUnused('panchayats', 'panchayat_id', panchayat_id);

    await pool.query(
      `INSERT INTO panchayats (panchayat_id, block_id, district_id, panchayat_name, panchayat_lgd)
       VALUES (?, ?, ?, ?, ?)`,
      [panchayat_id, block.block_id, block.district_id, panchayat_name, orNull(req.body.panchayat_lgd)]
    );
    res.status(201).json({ panchayat_id, panchayat_name });
  })
);

router.put(
  '/panchayats/:panchayat_id',
  asyncHandler(async (req, res) => {
    await loadPanchayat(req.user, req.params.panchayat_id);
    const panchayat_name = trim(req.body.panchayat_name);
    required({ 'GP name': panchayat_name });
    checkLengths({ panchayat_name });
    await pool.query('UPDATE panchayats SET panchayat_name = ? WHERE panchayat_id = ?', [
      panchayat_name,
      req.params.panchayat_id,
    ]);
    res.json({ panchayat_id: req.params.panchayat_id, panchayat_name });
  })
);

/** POST /api/mis/villages — block/district inherited from the parent GP. */
router.post(
  '/villages',
  // Creating geography/membership is State Admin only — a District or Block
  // Admin may browse and correct existing rows but not add new ones. Enforced
  // here as well as hidden in the UI: the UI only decides what is offered.
  requireRole('state_admin'),
  asyncHandler(async (req, res) => {
    const village_id = trim(req.body.village_id);
    const village_name = trim(req.body.village_name);
    required({ 'Village code': village_id, 'Village name': village_name, panchayat_id: req.body.panchayat_id });
    checkLengths({ village_id, village_name });

    const gp = await loadPanchayat(req.user, trim(req.body.panchayat_id));
    await assertUnused('villages', 'village_id', village_id);

    await pool.query(
      `INSERT INTO villages (village_id, panchayat_id, block_id, district_id, village_name, village_lgd)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [village_id, gp.panchayat_id, gp.block_id, gp.district_id, village_name, orNull(req.body.village_lgd)]
    );
    res.status(201).json({ village_id, village_name });
  })
);

router.put(
  '/villages/:village_id',
  asyncHandler(async (req, res) => {
    await loadVillage(req.user, req.params.village_id);
    const village_name = trim(req.body.village_name);
    required({ 'Village name': village_name });
    checkLengths({ village_name });
    await pool.query('UPDATE villages SET village_name = ? WHERE village_id = ?', [
      village_name,
      req.params.village_id,
    ]);
    res.json({ village_id: req.params.village_id, village_name });
  })
);

/** POST /api/mis/shgs — full geography inherited from the parent village. */
router.post(
  '/shgs',
  // Creating geography/membership is State Admin only — a District or Block
  // Admin may browse and correct existing rows but not add new ones. Enforced
  // here as well as hidden in the UI: the UI only decides what is offered.
  requireRole('state_admin'),
  asyncHandler(async (req, res) => {
    const shg_code = trim(req.body.shg_code);
    const shg_name = trim(req.body.shg_name);
    required({ 'SHG code': shg_code, 'SHG name': shg_name, village_id: req.body.village_id });
    checkLengths({ shg_code, shg_name });

    const village = await loadVillage(req.user, trim(req.body.village_id));
    await assertUnused('shg', 'shg_code', shg_code);

    await pool.query(
      `INSERT INTO shg (shg_code, shg_name, district_id, block_id, panchayat_id, village_id, formation_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        shg_code,
        shg_name,
        village.district_id,
        village.block_id,
        village.panchayat_id,
        village.village_id,
        dateOrNull(req.body.formation_date),
      ]
    );
    res.status(201).json({ shg_code, shg_name });
  })
);

router.put(
  '/shgs/:shg_code',
  asyncHandler(async (req, res) => {
    await loadShg(req.user, req.params.shg_code);
    const shg_name = trim(req.body.shg_name);
    required({ 'SHG name': shg_name });
    checkLengths({ shg_name });
    await pool.query('UPDATE shg SET shg_name = ?, formation_date = ? WHERE shg_code = ?', [
      shg_name,
      dateOrNull(req.body.formation_date),
      req.params.shg_code,
    ]);
    res.json({ shg_code: req.params.shg_code, shg_name });
  })
);

/**
 * POST /api/mis/members
 *
 * The five geography ids are NOT taken from the request body even though the
 * URL supplies them — they are read off the parent SHG row. An SHG belongs to
 * exactly one village/GP/block/district, so deriving them is both simpler and
 * immune to a hand-edited URL putting a member in a village its SHG is not in.
 *
 * The duplicate check is not belt-and-braces: `members` currently has NO
 * primary key (the bulk import dropped it), so nothing at the database level
 * stops the same member_code being inserted twice.
 */
router.post(
  '/members',
  // Creating geography/membership is State Admin only — a District or Block
  // Admin may browse and correct existing rows but not add new ones. Enforced
  // here as well as hidden in the UI: the UI only decides what is offered.
  requireRole('state_admin'),
  asyncHandler(async (req, res) => {
    const member_code = trim(req.body.member_code);
    const member_name = trim(req.body.member_name);
    required({ 'Member code': member_code, 'Member name': member_name, shg_code: req.body.shg_code });
    checkLengths({
      member_code, member_name,
      guardian_name: req.body.guardian_name, designation: req.body.designation,
      phone_no: req.body.phone_no, account_no: req.body.account_no,
      bank_name: req.body.bank_name, ifsc: req.body.ifsc, branch: req.body.branch,
    });

    const shg = await loadShg(req.user, trim(req.body.shg_code));
    await assertUnused('members', 'member_code', member_code);

    // account_no and bank_name are stored on `members` as well as in
    // bank_details: the full-export reads account_no from members (the
    // bank_details copy is masked at source) and falls back to m.bank_name for
    // members with no bank_details row.
    await pool.query(
      `INSERT INTO members
         (member_code, member_name, relation_name, dob, designation, phone_no, account_no,
          bank_name, shg_code, district_id, block_id, panchayat_id, village_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        member_code,
        member_name,
        orNull(req.body.guardian_name),
        dateOrNull(req.body.dob),
        orNull(req.body.designation),
        orNull(req.body.phone_no),
        orNull(req.body.account_no),
        orNull(req.body.bank_name),
        shg.shg_code,
        shg.district_id,
        shg.block_id,
        shg.panchayat_id,
        shg.village_id,
      ]
    );
    await saveBankDetails(member_code, req.body);
    res.status(201).json({ member_code, member_name });
  })
);

/**
 * PUT /api/mis/members/:member_code — basic details only.
 *
 * Deliberately cannot move a member to another SHG or change their code: those
 * would silently rewrite the geography every other screen groups them by, and
 * the spec's Edit button is for correcting basic details.
 */
router.put(
  '/members/:member_code',
  asyncHandler(async (req, res) => {
    const [[existing]] = await pool.query(
      'SELECT member_code, shg_code FROM members WHERE member_code = ?',
      [req.params.member_code]
    );
    if (!existing) return res.status(404).json({ error: 'Member not found' });
    if (existing.shg_code) await loadShg(req.user, existing.shg_code);

    const member_name = trim(req.body.member_name);
    required({ 'Member name': member_name });
    checkLengths({
      member_name,
      guardian_name: req.body.guardian_name, designation: req.body.designation,
      phone_no: req.body.phone_no, account_no: req.body.account_no,
      bank_name: req.body.bank_name, ifsc: req.body.ifsc, branch: req.body.branch,
    });

    await pool.query(
      `UPDATE members
          SET member_name = ?, relation_name = ?, dob = ?, designation = ?,
              phone_no = ?, account_no = ?, bank_name = ?
        WHERE member_code = ?`,
      [
        member_name,
        orNull(req.body.guardian_name),
        dateOrNull(req.body.dob),
        orNull(req.body.designation),
        orNull(req.body.phone_no),
        orNull(req.body.account_no),
        orNull(req.body.bank_name),
        req.params.member_code,
      ]
    );
    await saveBankDetails(req.params.member_code, req.body);
    res.json({ member_code: req.params.member_code, member_name });
  })
);

module.exports = router;
