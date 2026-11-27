'use strict';

const express = require('express');
const pool = require('../config/db');
const { verifyToken, scopeFilter } = require('../middleware/auth');
const { indexHint } = require('../config/memberIndexes');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();
router.use(verifyToken);

/**
 * GET /api/dashboard/flood-impact
 *
 * Headline totals for the two stat rows at the top of the dashboard, scoped to
 * flood-affected districts (districts.flood_status = 1) and then further to the
 * caller's own district/block. Mirrors the per-row aggregate that
 * records.routes.js exposes for /records, but collapsed to a single row.
 *
 * Same performance reasoning as records.routes.js: member counts come from the
 * covering indexes added in migration 016 via FORCE INDEX (without it MySQL
 * does a random row fetch per member — ~500k for the flood districts), and the
 * money totals come off a de-duplicated "latest completed survey per member"
 * derived table so a member with two completed surveys can't double-count.
 */
router.get(
  '/flood-impact',
  asyncHandler(async (req, res) => {
    const role = req.user.role;

    // Geography filter, narrowed by role. State admins see every flood
    // district; district/block admins are pinned to their own scope.
    let memberWhere = 'm.district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)';
    let indexName = 'idx_members_district_flood';
    const params = [];
    if (role === 'district_admin') {
      memberWhere = 'm.district_id = ?';
      params.push(req.user.district_id);
    } else if (role === 'block_admin' || role === 'cadre') {
      memberWhere = 'm.block_id = ?';
      indexName = 'idx_members_block_flood';
      params.push(req.user.block_id);
    }

    // Resolve the hint at request time instead of hardcoding FORCE INDEX.
    // A missing index makes FORCE INDEX a hard error (ER_KEY_DOES_NOT_EXITS),
    // not a hint MySQL can ignore, so hardcoding it turns any database whose
    // indexes are incomplete into a 500. A live dump did exactly that: it
    // restored idx_members_district_flood but not idx_members_block_flood, so
    // this endpoint broke for block admins and cadres while state and district
    // admins kept working. Without the hint the query is slower but correct.
    const hint = await indexHint(indexName);

    const [[members]] = await pool.query(
      `SELECT COUNT(*) AS total_members,
              SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected_members
       FROM members m ${hint}
       WHERE ${memberWhere}`,
      params
    );

    const [[surveys]] = await pool.query(
      `SELECT COUNT(DISTINCT CASE WHEN m.flood_affected = 1 THEN m.member_code END) AS affected_survey_completed,
              COALESCE(SUM(s.agriculture_total_loss_amount), 0) AS agriculture_total_loss,
              COALESCE(SUM(s.enterprise_total_loss_amount), 0)  AS enterprise_total_loss,
              COALESCE(SUM(s.livestock_total_loss_amount), 0)   AS livestock_total_loss,
              COALESCE(SUM(COALESCE(s.shg_loan_outstanding, 0) + COALESCE(s.bank_loan_outstanding, 0) +
                           COALESCE(s.pmfme_outstanding, 0) + COALESCE(s.cef_outstanding, 0) +
                           COALESCE(s.agey_outstanding, 0)), 0) AS total_outstanding_loan
       FROM (
         SELECT s1.* FROM surveys s1
         INNER JOIN (
           SELECT member_code, MAX(survey_id) AS max_id
           FROM surveys WHERE survey_status = 1 GROUP BY member_code
         ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id
       ) s
       JOIN members m ON m.member_code = s.member_code
       WHERE ${memberWhere}`,
      params
    );

    const affected = Number(members.affected_members) || 0;
    const completed = Number(surveys.affected_survey_completed) || 0;
    res.json({
      total_members: Number(members.total_members) || 0,
      affected_members: affected,
      affected_survey_completed: completed,
      affected_survey_not_completed: Math.max(0, affected - completed),
      agriculture_total_loss: surveys.agriculture_total_loss,
      enterprise_total_loss: surveys.enterprise_total_loss,
      livestock_total_loss: surveys.livestock_total_loss,
      total_outstanding_loan: surveys.total_outstanding_loan,
    });
  })
);

// GET /api/dashboard/summary?district_id=&block_id=
router.get(
  '/summary',
  asyncHandler(async (req, res) => {
    const scope = scopeFilter(req.user, { districtCol: 's.district_id', blockCol: 's.block_id' });
    const clauses = [scope.clause];
    const params = [...scope.params];
    if (req.user.role === 'state_admin' && req.query.district_id) {
      clauses.push('s.district_id = ?');
      params.push(req.query.district_id);
    }
    if ((req.user.role === 'state_admin' || req.user.role === 'district_admin') && req.query.block_id) {
      clauses.push('s.block_id = ?');
      params.push(req.query.block_id);
    }
    const where = clauses.join(' AND ');

    const [[totals]] = await pool.query(
      `SELECT
       COUNT(*) AS total_surveys,
       SUM(agriculture_affected) AS agriculture_affected,
       SUM(enterprise_affected) AS enterprise_affected,
       SUM(livestock_cow) AS livestock_cow,
       SUM(livestock_pig) AS livestock_pig,
       SUM(livestock_goat) AS livestock_goat,
       SUM(livestock_backyard_chicken) AS livestock_backyard_chicken,
       SUM(livestock_broiler) AS livestock_broiler,
       SUM(livestock_total_loss_amount) AS livestock_total_loss_amount,
       SUM(agriculture_total_loss_amount) AS agriculture_total_loss_amount,
       SUM(enterprise_total_loss_amount) AS enterprise_total_loss_amount,
       SUM(shg_loan_outstanding) AS shg_loan_outstanding,
       SUM(bank_loan_outstanding) AS bank_loan_outstanding,
       SUM(pmfme_outstanding) AS pmfme_outstanding,
       SUM(cef_outstanding) AS cef_outstanding,
       SUM(agey_outstanding) AS agey_outstanding
     FROM surveys s WHERE ${where}`,
      params
    );

    const [byDistrict] = await pool.query(
      `SELECT d.district_name, s.district_id, COUNT(*) AS count
     FROM surveys s JOIN districts d ON d.district_id = s.district_id
     WHERE ${where} GROUP BY s.district_id, d.district_name ORDER BY count DESC`,
      params
    );

    const [byBlock] = await pool.query(
      `SELECT b.block_name, s.block_id, COUNT(*) AS count
     FROM surveys s JOIN blocks b ON b.block_id = s.block_id
     WHERE ${where} GROUP BY s.block_id, b.block_name ORDER BY count DESC LIMIT 50`,
      params
    );

    res.json({ totals, byDistrict, byBlock });
  })
);

// GET /api/dashboard/drilldown?level=district|block|gp|village|shg|member&<parent id>
// One level of the District -> Block -> GP -> Village -> SHG -> Member drill-down.
// Each admin role has a forced starting level/scope; deeper levels just need the
// parent id and are otherwise open to any admin role (RBAC was already enforced
// by whichever ancestor id they were able to obtain from the level above).
router.get(
  '/drilldown',
  asyncHandler(async (req, res) => {
    const { level } = req.query;
    const role = req.user.role;

    if (level === 'district') {
      if (role !== 'state_admin') return res.status(403).json({ error: 'Not permitted at this level' });
      const [rows] = await pool.query(
        `SELECT d.district_name AS label, s.district_id AS id, COUNT(*) AS count,
                COALESCE(SUM(
                  COALESCE(s.livestock_cow, 0) + COALESCE(s.livestock_pig, 0) + COALESCE(s.livestock_goat, 0) +
                  COALESCE(s.livestock_backyard_chicken, 0) + COALESCE(s.livestock_broiler, 0)
                ), 0) AS total_livestock,
                COALESCE(SUM(
                  COALESCE(s.livestock_cow, 0) + COALESCE(s.livestock_pig, 0) + COALESCE(s.livestock_goat, 0) +
                  COALESCE(s.livestock_backyard_chicken, 0) + COALESCE(s.livestock_broiler, 0)
                ), 0) AS total_livestock_missing
         FROM surveys s JOIN districts d ON d.district_id = s.district_id
         GROUP BY s.district_id, d.district_name ORDER BY d.district_name`
      );
      return res.json(rows);
    }

    if (level === 'block') {
      if (role === 'block_admin') return res.status(403).json({ error: 'Not permitted at this level' });
      const districtId = role === 'district_admin' ? req.user.district_id : req.query.district_id;
      if (!districtId) return res.status(400).json({ error: 'district_id required' });
      const [rows] = await pool.query(
        `SELECT b.block_name AS label, s.block_id AS id, COUNT(*) AS count
         FROM surveys s JOIN blocks b ON b.block_id = s.block_id
         WHERE s.district_id = ? GROUP BY s.block_id, b.block_name ORDER BY b.block_name`,
        [districtId]
      );
      return res.json(rows);
    }

    if (level === 'gp') {
      const blockId = role === 'block_admin' ? req.user.block_id : req.query.block_id;
      if (!blockId) return res.status(400).json({ error: 'block_id required' });
      const [rows] = await pool.query(
        `SELECT p.panchayat_name AS label, s.panchayat_id AS id, COUNT(*) AS count
         FROM surveys s JOIN panchayats p ON p.panchayat_id = s.panchayat_id
         WHERE s.block_id = ? GROUP BY s.panchayat_id, p.panchayat_name ORDER BY p.panchayat_name`,
        [blockId]
      );
      return res.json(rows);
    }

    if (level === 'village') {
      const { panchayat_id } = req.query;
      if (!panchayat_id) return res.status(400).json({ error: 'panchayat_id required' });
      const [rows] = await pool.query(
        `SELECT v.village_name AS label, s.village_id AS id, COUNT(*) AS count
         FROM surveys s JOIN villages v ON v.village_id = s.village_id
         WHERE s.panchayat_id = ? GROUP BY s.village_id, v.village_name ORDER BY v.village_name`,
        [panchayat_id]
      );
      return res.json(rows);
    }

    if (level === 'shg') {
      const { village_id } = req.query;
      if (!village_id) return res.status(400).json({ error: 'village_id required' });
      const [rows] = await pool.query(
        `SELECT s.shg_name AS label, s.shg_code AS id, COUNT(*) AS count
         FROM surveys s
         WHERE s.village_id = ? GROUP BY s.shg_code, s.shg_name ORDER BY s.shg_name`,
        [village_id]
      );
      return res.json(rows);
    }

    if (level === 'member') {
      const { shg_code } = req.query;
      if (!shg_code) return res.status(400).json({ error: 'shg_code required' });
      const [rows] = await pool.query(
        `SELECT survey_id, member_name, mobile_number, survey_date, surveyor_name,
                agriculture_affected, enterprise_affected
         FROM surveys WHERE shg_code = ? ORDER BY survey_date DESC`,
        [shg_code]
      );
      return res.json(rows);
    }

    return res.status(400).json({ error: 'Invalid level' });
  })
);

module.exports = router;
