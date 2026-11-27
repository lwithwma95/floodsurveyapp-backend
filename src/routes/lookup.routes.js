'use strict';

const express = require('express');
const pool = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();

// District/Block/GP/Village/CLF/VO are public reference geography (no PII) — the
// public cadre registration page needs these before the user has a token. SHG and
// member lookups carry personal data and stay behind auth below (except the
// exact-code member lookup, which registration also needs before login).
router.get(
  '/districts',
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query('SELECT district_id, district_name FROM districts ORDER BY district_name');
    res.json(rows);
  })
);

// Bank Name dropdowns (Individual Bank Loan / PMFME Loan) on the survey form.
router.get(
  '/banks',
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query('SELECT bank_id, bank_name FROM banks ORDER BY bank_name');
    res.json(rows);
  })
);

router.get(
  '/blocks',
  asyncHandler(async (req, res) => {
    const { district_id } = req.query;
    if (!district_id) return res.status(400).json({ error: 'district_id required' });
    const [rows] = await pool.query(
      'SELECT block_id, block_name FROM blocks WHERE district_id = ? ORDER BY block_name',
      [district_id]
    );
    res.json(rows);
  })
);

router.get(
  '/panchayats',
  asyncHandler(async (req, res) => {
    const { block_id } = req.query;
    if (!block_id) return res.status(400).json({ error: 'block_id required' });
    const [rows] = await pool.query(
      'SELECT panchayat_id, panchayat_name FROM panchayats WHERE block_id = ? ORDER BY panchayat_name',
      [block_id]
    );
    res.json(rows);
  })
);

router.get(
  '/villages',
  asyncHandler(async (req, res) => {
    const { panchayat_id } = req.query;
    if (!panchayat_id) return res.status(400).json({ error: 'panchayat_id required' });
    const [rows] = await pool.query(
      'SELECT village_id, village_name FROM villages WHERE panchayat_id = ? ORDER BY village_name',
      [panchayat_id]
    );
    res.json(rows);
  })
);

// CLF/VO options are derived directly from the shg table's own denormalized
// clf_code/clf_name/vo_code/vo_name columns (straight from the source dump) —
// the standalone clf/vo tables are no longer used.
router.get(
  '/clf',
  asyncHandler(async (req, res) => {
    const { block_id } = req.query;
    if (!block_id) return res.status(400).json({ error: 'block_id required' });
    const [rows] = await pool.query(
      `SELECT DISTINCT clf_code, clf_name FROM shg
       WHERE block_id = ? AND clf_code IS NOT NULL ORDER BY clf_name`,
      [block_id]
    );
    res.json(rows);
  })
);

router.get(
  '/vo',
  asyncHandler(async (req, res) => {
    const { clf_code } = req.query;
    if (!clf_code) return res.status(400).json({ error: 'clf_code required' });
    const [rows] = await pool.query(
      `SELECT DISTINCT vo_code, vo_name FROM shg
       WHERE clf_code = ? AND vo_code IS NOT NULL ORDER BY vo_name`,
      [clf_code]
    );
    res.json(rows);
  })
);

// Full member record enriched with its SHG's CLF/VO names, its district/block/
// village/GP names — one row carries everything the registration form and the
// survey form's General step need, no separate cascading lookups required.
//
// village_id falls back to the member's SHG. The source import left village_id
// NULL on a large share of members (~342k, 9% of the table) while populating it
// on every SHG, and an SHG belongs to exactly one village — so the SHG row is an
// authoritative stand-in. Without this the survey form received village_id:null,
// which overwrote the Village the cadre had selected and made POST /surveys
// reject the submit as missing village_id. Resolving it here fixes it for every
// caller at once rather than relying on each screen to compensate.
const MEMBER_DETAIL_SELECT = `
  SELECT m.member_code, m.member_id, m.member_name, m.gender, m.phone_no,
         m.relation_name AS guardian_name, m.shg_code, sh.shg_name,
         sh.clf_code, sh.clf_name, sh.vo_code, sh.vo_name,
         m.district_id, d.district_name, m.block_id, bl.block_name,
         COALESCE(m.panchayat_id, sh.panchayat_id) AS panchayat_id, p.panchayat_name,
         COALESCE(m.village_id, sh.village_id) AS village_id, v.village_name,
         m.flood_affected, m.mmua_grant
  FROM members m
  LEFT JOIN shg sh ON sh.shg_code = m.shg_code
  LEFT JOIN districts d ON d.district_id = m.district_id
  LEFT JOIN blocks bl ON bl.block_id = m.block_id
  LEFT JOIN panchayats p ON p.panchayat_id = COALESCE(m.panchayat_id, sh.panchayat_id)
  LEFT JOIN villages v ON v.village_id = COALESCE(m.village_id, sh.village_id)
`;

// GET /lookups/member-by-code?member_code=... - public, exact match only (no
// free-text search) so the registration page can look itself up without a
// login while keeping the member directory from being publicly browsable.
router.get(
  '/member-by-code',
  asyncHandler(async (req, res) => {
    const { member_code } = req.query;
    if (!member_code) return res.status(400).json({ error: 'member_code required' });
    const [rows] = await pool.query(`${MEMBER_DETAIL_SELECT} WHERE m.member_code = ?`, [member_code]);
    res.json(rows[0] || null);
  })
);

// Cheap follow-up lookup for each member's latest survey_status — scoped to
// just the member_codes already fetched (at most 100), so it's a bounded
// indexed lookup against surveys.member_code regardless of table size (see the
// /members search fix above for why an unbounded per-row lookup is dangerous
// here).
//
// `validate` rides along on the same query so MemberPicker can show a survey
// the Block Admin has already Approved/Rejected as locked, instead of letting
// the cadre open it and only then hit the 403 from PUT /surveys/:id.
async function attachSurveyStatus(rows) {
  if (rows.length === 0) return rows;
  const codes = rows.map((r) => r.member_code);
  const [statuses] = await pool.query(
    'SELECT member_code, survey_status, COALESCE(validate, 0) AS validate FROM surveys WHERE member_code IN (?) ORDER BY survey_id DESC',
    [codes]
  );
  const statusMap = new Map();
  for (const s of statuses) if (!statusMap.has(s.member_code)) statusMap.set(s.member_code, s);
  for (const r of rows) {
    const latest = statusMap.get(r.member_code);
    r.survey_status = latest ? latest.survey_status : null;
    r.validate = latest ? Number(latest.validate) : 0;
  }
  return rows;
}

router.use(verifyToken);

router.get(
  '/shg',
  asyncHandler(async (req, res) => {
    const { vo_code, village_id, block_id, search } = req.query;
    if (!vo_code && !village_id && !search) {
      return res.status(400).json({ error: 'vo_code, village_id, or search required' });
    }
    const clauses = [];
    const params = [];
    if (vo_code) {
      clauses.push('sh.vo_code = ?');
      params.push(vo_code);
    }
    if (village_id) {
      clauses.push('sh.village_id = ?');
      params.push(village_id);
    }
    if (block_id) {
      clauses.push('sh.block_id = ?');
      params.push(block_id);
    }
    if (search) {
      clauses.push('(sh.shg_name LIKE ? OR sh.shg_code LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    // The cap guards the unbounded free-text search only — '%term%' against
    // 364k SHGs matches thousands of rows for a short term. vo_code/village_id
    // are already bounded by the hierarchy (the largest village statewide holds
    // 431 SHGs), and capping those at 100 silently truncated the survey form's
    // SHG dropdown mid-alphabet: NAPHUK GAON has 113, so the last 13 by name
    // were unreachable and cadres belonging to them could not file a survey at
    // all. That select has no search box, so there was no way round it from the
    // UI either. 1000 stays well clear of the real ceiling while still stopping
    // a bad village_id from streaming the table.
    const limit = vo_code || village_id ? 1000 : 100;
    const [rows] = await pool.query(
      `SELECT sh.shg_code, sh.shg_name, sh.clf_code, sh.clf_name, sh.vo_code, sh.vo_name,
              sh.district_id, sh.block_id, sh.panchayat_id, p.panchayat_name, sh.village_id, v.village_name
       FROM shg sh
       LEFT JOIN panchayats p ON p.panchayat_id = sh.panchayat_id
       LEFT JOIN villages v ON v.village_id = sh.village_id
       WHERE ${clauses.join(' AND ')} ORDER BY sh.shg_name LIMIT ${limit}`,
      params
    );
    res.json(rows);
  })
);

router.get(
  '/members',
  asyncHandler(async (req, res) => {
    const { shg_code, search } = req.query;
    if (!shg_code && !search) return res.status(400).json({ error: 'shg_code or search required' });
    const clauses = [];
    const params = [];
    if (shg_code) {
      clauses.push('m.shg_code = ?');
      params.push(shg_code);
    }
    if (search) {
      const term = search.trim();
      clauses.push('(m.member_name LIKE ? OR m.phone_no LIKE ? OR m.member_code LIKE ?)');
      if (shg_code) {
        // Already scoped to one SHG's small roster — a substring match anywhere
        // in the name/phone/code is cheap here.
        params.push(`%${term}%`, `%${term}%`, `%${term}%`);
      } else {
        // Unscoped search across ~3.8M members — a leading '%' defeats every
        // index on name/phone/code and forces a full scan that can take minutes.
        // Prefix-matching keeps this on the existing name/phone/PK indexes.
        params.push(`${term}%`, `${term}%`, `${term}%`);
      }
    }
    const [rows] = await pool.query(
      `${MEMBER_DETAIL_SELECT} WHERE ${clauses.join(' AND ')} ORDER BY m.member_name LIMIT 100`,
      params
    );
    await attachSurveyStatus(rows);
    res.json(rows);
  })
);

// PUT /lookups/members/:member_code/flood-affected - cadre quick-tags a member
// as Affected (1) or Not Affected (2) directly from the SHG member picker,
// independent of whether a full survey has been filled in for them yet.
// Passing null resets the tag back to untouched (the "Reset" button on a
// Not-Affected member).
//
// mmua_grant rides along on the same call because the cadre answers it in the
// same confirmation dialog: 1 = Yes (MMUA beneficiary), 2 = No, 0 = not asked.
// It's optional here so the Affected path and Reset, which don't ask, can omit
// it entirely rather than sending a placeholder.
router.put(
  '/members/:member_code/flood-affected',
  requireRole('cadre'),
  asyncHandler(async (req, res) => {
    const raw = req.body.flood_affected;
    const flood_affected = raw === null ? null : Number(raw);
    if (flood_affected !== null && ![1, 2].includes(flood_affected)) {
      return res.status(400).json({ error: 'flood_affected must be 1 (Affected), 2 (Not Affected), or null (reset)' });
    }

    const mmuaRaw = req.body.mmua_grant;
    const hasMmua = mmuaRaw !== undefined && mmuaRaw !== null && mmuaRaw !== '';
    const mmua_grant = hasMmua ? Number(mmuaRaw) : null;
    if (hasMmua && ![0, 1, 2].includes(mmua_grant)) {
      return res.status(400).json({ error: 'mmua_grant must be 1 (Yes), 2 (No), or 0 (not asked)' });
    }

    // A validated survey pins the member's flood tag. The Block Admin approved a
    // record stating this member is Affected; letting the cadre reset or re-tag
    // them afterwards would leave that approval attesting to something the data
    // no longer says, and Reset additionally wipes the MMUA answer. MemberPicker
    // hides the button on the same condition — this is the guard behind it, so
    // a stale tab cannot get round it.
    const [[latest]] = await pool.query(
      'SELECT COALESCE(validate, 0) AS validate FROM surveys WHERE member_code = ? ORDER BY survey_id DESC LIMIT 1',
      [req.params.member_code]
    );
    if (latest && (Number(latest.validate) === 1 || Number(latest.validate) === 2)) {
      return res.status(403).json({
        error:
          "This member's survey has been validated by the Block Admin, so their Affected status can no longer be changed.",
      });
    }

    // Resetting the flood tag also clears the MMUA answer — it was collected as
    // part of the same decision, so leaving it behind would strand an answer
    // the cadre can no longer see or change from the member list.
    const sets = ['flood_affected = ?'];
    const params = [flood_affected];
    if (flood_affected === null) {
      sets.push('mmua_grant = 0');
    } else if (hasMmua) {
      sets.push('mmua_grant = ?');
      params.push(mmua_grant);
    }
    params.push(req.params.member_code);

    const [result] = await pool.query(`UPDATE members SET ${sets.join(', ')} WHERE member_code = ?`, params);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Member not found' });
    res.json({ member_code: req.params.member_code, flood_affected, mmua_grant: flood_affected === null ? 0 : mmua_grant });
  })
);

// PUT /lookups/members/:member_code/mmua-grant - sets MMUA beneficiary status
// on its own, without touching the flood tag.
//
// The member picker's Not-Affected dialog sets both at once (they're answered
// together there), but the survey form's Loans step collects MMUA for a member
// who is already tagged Affected — reusing the combined endpoint there would
// mean re-sending flood_affected and risking clobbering it. MMUA lives on
// `members`, not `surveys`, so it is saved separately from the survey payload.
// block_admin is here because the survey form is also reached through
// Validation's "Proceed for Correction". The Loans step saves MMUA on this
// separate call, so a cadre-only guard let the survey itself save and then
// failed the follow-up with "Insufficient permissions" — leaving the correction
// half-applied and the admin stranded on the form.
router.put(
  '/members/:member_code/mmua-grant',
  requireRole('cadre', 'block_admin'),
  asyncHandler(async (req, res) => {
    const raw = req.body.mmua_grant;
    const mmua_grant = raw === '' || raw === null || raw === undefined ? 0 : Number(raw);
    if (![0, 1, 2].includes(mmua_grant)) {
      return res.status(400).json({ error: 'mmua_grant must be 1 (Yes), 2 (No), or 0 (not asked)' });
    }
    const [result] = await pool.query('UPDATE members SET mmua_grant = ? WHERE member_code = ?', [
      mmua_grant,
      req.params.member_code,
    ]);
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Member not found' });
    res.json({ member_code: req.params.member_code, mmua_grant });
  })
);

module.exports = router;
