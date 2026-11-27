'use strict';

const express = require('express');
const pool = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();
router.use(verifyToken);

/**
 * Loan moratorium consent.
 *
 * Eligibility is one rule, applied identically everywhere here:
 *     the member's latest survey has validate = 1
 *     AND that survey records bank_loan_outstanding > 0
 *
 * A moratorium only means anything for someone actually carrying a bank loan,
 * and only an approved survey is trustworthy enough to act on. Written once and
 * reused so the member list and the save guard cannot disagree — otherwise a
 * cadre could see a member listed and then have their submission silently drop
 * that row.
 *
 * Split FROM / WHERE because callers add their own LEFT JOINs, which SQL
 * requires before the WHERE clause.
 */
const LATEST_SURVEY = `
  SELECT s1.* FROM surveys s1
  INNER JOIN (
    SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
  ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id`;

const ELIGIBLE_FROM = `
  FROM members m
  JOIN (${LATEST_SURVEY}) s ON s.member_code = m.member_code
  LEFT JOIN shg sh ON sh.shg_code = m.shg_code`;

const ELIGIBLE_WHERE = 'WHERE s.validate = 1 AND s.bank_loan_outstanding > 0';

// members geography is patchy; the SHG is the reliable fallback, same as
// /records and the survey form.
const GP = 'COALESCE(m.panchayat_id, sh.panchayat_id)';
const VILLAGE = 'COALESCE(m.village_id, sh.village_id)';

/**
 * Cadres are pinned to their own block. Admins are not — they get read-only
 * access to the whole state, which is why the block filter is conditional
 * rather than baked into ELIGIBLE_WHERE.
 */
function blockScope(req, params) {
  if (req.user.role !== 'cadre') return '';
  params.push(req.user.block_id);
  return 'AND m.block_id = ?';
}

router.get(
  '/gps',
  asyncHandler(async (req, res) => {
    const params = [];
    const scope = blockScope(req, params);
    const [rows] = await pool.query(
      `SELECT ${GP} AS panchayat_id, p.panchayat_name,
              COUNT(DISTINCT m.member_code) AS eligible_members
       ${ELIGIBLE_FROM}
       LEFT JOIN panchayats p ON p.panchayat_id = ${GP}
       ${ELIGIBLE_WHERE} ${scope}
       GROUP BY ${GP}, p.panchayat_name
       HAVING panchayat_id IS NOT NULL
       ORDER BY p.panchayat_name`,
      params
    );
    res.json(rows);
  })
);

router.get(
  '/villages',
  asyncHandler(async (req, res) => {
    const { panchayat_id } = req.query;
    if (!panchayat_id) return res.status(400).json({ error: 'panchayat_id required' });
    const params = [];
    const scope = blockScope(req, params);
    params.push(panchayat_id);
    const [rows] = await pool.query(
      `SELECT ${VILLAGE} AS village_id, v.village_name,
              COUNT(DISTINCT m.member_code) AS eligible_members
       ${ELIGIBLE_FROM}
       LEFT JOIN villages v ON v.village_id = ${VILLAGE}
       ${ELIGIBLE_WHERE} ${scope} AND ${GP} = ?
       GROUP BY ${VILLAGE}, v.village_name
       HAVING village_id IS NOT NULL
       ORDER BY v.village_name`,
      params
    );
    res.json(rows);
  })
);

router.get(
  '/shgs',
  asyncHandler(async (req, res) => {
    const { village_id } = req.query;
    if (!village_id) return res.status(400).json({ error: 'village_id required' });
    const params = [];
    const scope = blockScope(req, params);
    params.push(village_id);
    const [rows] = await pool.query(
      `SELECT m.shg_code, MAX(sh.shg_name) AS shg_name,
              COUNT(DISTINCT m.member_code) AS eligible_members,
              COUNT(DISTINCT CASE WHEN s.moratorium IS NOT NULL THEN m.member_code END) AS answered_members
       ${ELIGIBLE_FROM}
       ${ELIGIBLE_WHERE} ${scope} AND ${VILLAGE} = ?
       GROUP BY m.shg_code
       ORDER BY shg_name`,
      params
    );
    res.json(rows);
  })
);

/**
 * Search SHGs directly by code or name, skipping the GP/Village drill-down.
 *
 * Prefix match, not `%term%`: `shg` holds ~364k rows and a leading wildcard
 * defeats every index on it — the same reason lookup.routes.js prefix-matches
 * its member search.
 */
router.get(
  '/shg-search',
  asyncHandler(async (req, res) => {
    const term = (req.query.q || '').trim();
    if (term.length < 2) return res.status(400).json({ error: 'Enter at least 2 characters' });
    const params = [];
    const scope = blockScope(req, params);
    params.push(`${term}%`, `${term}%`);
    const [rows] = await pool.query(
      `SELECT m.shg_code, MAX(sh.shg_name) AS shg_name,
              MAX(v.village_name) AS village_name, MAX(p.panchayat_name) AS panchayat_name,
              COUNT(DISTINCT m.member_code) AS eligible_members,
              COUNT(DISTINCT CASE WHEN s.moratorium IS NOT NULL THEN m.member_code END) AS answered_members
       ${ELIGIBLE_FROM}
       LEFT JOIN villages v ON v.village_id = ${VILLAGE}
       LEFT JOIN panchayats p ON p.panchayat_id = ${GP}
       ${ELIGIBLE_WHERE} ${scope} AND (sh.shg_name LIKE ? OR m.shg_code LIKE ?)
       GROUP BY m.shg_code
       ORDER BY shg_name
       LIMIT 50`,
      params
    );
    res.json(rows);
  })
);

// Members of one SHG, with any consent already recorded.
//
// Reads consent from surveys.moratorium and deliberately does NOT join the
// `moratoriums` audit table. It used to, only to expose an `answered_at` the
// page never rendered — and that join made this endpoint 500 on any deployment
// where migration 026 had not run yet, while every other endpoint here worked.
// Nothing on the read path should depend on the audit table.
router.get(
  '/members',
  asyncHandler(async (req, res) => {
    const { shg_code } = req.query;
    if (!shg_code) return res.status(400).json({ error: 'shg_code required' });
    const params = [];
    const scope = blockScope(req, params);
    params.push(shg_code);
    const [rows] = await pool.query(
      `SELECT m.member_code, m.member_name, m.phone_no, m.shg_code, sh.shg_name,
              m.district_id, m.block_id,
              ${GP} AS panchayat_id, ${VILLAGE} AS village_id,
              s.survey_id,
              COALESCE(s.bank_loan_outstanding, 0) AS bank_loan_outstanding,
              COALESCE(s.moratorium, 0) AS consent
       ${ELIGIBLE_FROM}
       ${ELIGIBLE_WHERE} ${scope} AND m.shg_code = ?
       ORDER BY m.member_name`,
      params
    );
    res.json(rows);
  })
);

const VALID_CONSENT = new Set([0, 1, 2]);

/**
 * Save consent for a whole list in one request.
 *
 * The page submits every member it is showing, so the payload is an array and
 * one round-trip covers the SHG. Written in a transaction: a partly-saved list
 * would leave the cadre unable to tell which rows landed.
 *
 * Every member_code is re-checked against the eligibility rule rather than
 * trusted — a stale page, or a direct POST, must not be able to record consent
 * for someone with no approved survey or no outstanding loan.
 */
router.post(
  '/',
  requireRole('cadre'),
  asyncHandler(async (req, res) => {
    const records = Array.isArray(req.body.records) ? req.body.records : null;
    if (!records) return res.status(400).json({ error: 'records array required' });
    if (records.length === 0) return res.status(400).json({ error: 'Nothing to submit' });

    const byCode = new Map();
    for (const r of records) {
      const code = String(r.member_code || '').trim();
      if (!code) return res.status(400).json({ error: 'Every record needs a member_code' });
      const consent = Number(r.consent);
      if (!VALID_CONSENT.has(consent)) {
        return res.status(400).json({ error: `Invalid consent "${r.consent}" for ${code} (expected 0, 1 or 2)` });
      }
      byCode.set(code, consent);
    }

    const codes = [...byCode.keys()];
    const params = [];
    const scope = blockScope(req, params);
    params.push(codes);
    const [eligible] = await pool.query(
      `SELECT m.member_code, m.member_name, m.district_id, m.block_id, m.shg_code,
              ${GP} AS panchayat_id, ${VILLAGE} AS village_id,
              s.survey_id, COALESCE(s.bank_loan_outstanding, 0) AS bank_loan_outstanding
       ${ELIGIBLE_FROM}
       ${ELIGIBLE_WHERE} ${scope} AND m.member_code IN (?)`,
      params
    );
    if (eligible.length !== codes.length) {
      const ok = new Set(eligible.map((e) => e.member_code));
      const rejected = codes.filter((c) => !ok.has(c));
      return res.status(400).json({
        error: `${rejected.length} member(s) are not eligible for a moratorium`,
        rejected,
      });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const e of eligible) {
        const consent = byCode.get(e.member_code);
        await conn.query(
          `INSERT INTO moratoriums
             (member_code, member_name, survey_id, district_id, block_id, panchayat_id,
              village_id, shg_code, consent, bank_loan_outstanding, created_by)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)
           ON DUPLICATE KEY UPDATE
             consent = VALUES(consent),
             bank_loan_outstanding = VALUES(bank_loan_outstanding),
             survey_id = VALUES(survey_id)`,
          [
            e.member_code, e.member_name, e.survey_id, e.district_id, e.block_id,
            e.panchayat_id, e.village_id, e.shg_code, consent,
            e.bank_loan_outstanding, req.user.id,
          ]
        );
        // surveys.moratorium is the value every other screen reads — the admin
        // survey view, the full export and any report. The `moratoriums` row
        // above stays as the audit record: who submitted it, when, and what the
        // loan balance was at the time, none of which fits on `surveys`.
        //
        // Default (0) writes NULL, not 0: on `surveys` the column means "the
        // cadre's decision", and leaving the slider centred is the absence of
        // one. A 0 there would read as a third verdict that does not exist.
        await conn.query('UPDATE surveys SET moratorium = ? WHERE survey_id = ?', [
          consent === 0 ? null : consent,
          e.survey_id,
        ]);
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const counts = { yes: 0, no: 0, pending: 0 };
    for (const c of byCode.values()) {
      if (c === 1) counts.yes += 1;
      else if (c === 2) counts.no += 1;
      else counts.pending += 1;
    }
    res.status(201).json({ saved: eligible.length, ...counts });
  })
);

module.exports = router;
