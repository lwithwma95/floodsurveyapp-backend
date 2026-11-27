'use strict';

/**
 * Block-admin validation of completed surveys.
 *
 * The screen drills GP -> Village -> SHG and then lists that SHG's flood
 * affected members so each one's survey can be Approved, Rejected or flagged
 * for correction. State and District Admins reach the same lists through the
 * levels above their own.
 *
 * surveys.validate
 * ----------------
 *   0  not validated yet (default)
 *   1  Approved         final
 *   2  Rejected         final
 *   3  Need Correction  not final — the Block Admin is fixing the record and
 *                       will Approve it afterwards
 *
 * Roles
 * -----
 *   block_admin     decides (approve / reject / correction) inside their block
 *   district_admin  resets a decision inside their own district
 *   state_admin     read-only, everywhere
 *
 * Those are enforced per-endpoint with requireRole AND re-checked against the
 * row's own geography in outOfScope — requireRole alone would let a block
 * admin validate another block's survey by posting its id directly.
 *
 * validate is read as COALESCE(validate, 0) throughout: the column is NOT NULL
 * DEFAULT 0 on a freshly migrated database but NULLable on the development one
 * where it was added by hand (see migration 025), and "not validated yet" has
 * to mean the same thing on both.
 */

const express = require('express');
const pool = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();
router.use(verifyToken);

// The only two rejection reasons the UI offers. Validated server-side as well
// so a hand-rolled request cannot store arbitrary text in a column the admin
// screens render.
const REJECT_REMARKS = ['Not Affected', 'Inactive Member'];

/**
 * Reject a row whose district/block sits outside the caller's own.
 *
 * The geography ids in the URL come from the client, so every endpoint that
 * returns member data re-derives the row's real district/block from the
 * database and checks it here. A state admin passes everything.
 *
 * Returns an { status, message } error object, or null when the caller is
 * allowed through.
 */
function outOfScope(user, row) {
  if (user.role === 'district_admin' && String(row.district_id) !== String(user.district_id)) {
    return { status: 403, message: 'That location is outside your district' };
  }
  if (user.role === 'block_admin' && String(row.block_id) !== String(user.block_id)) {
    return { status: 403, message: 'That location is outside your block' };
  }
  return null;
}

/**
 * Reject a survey that sits outside the caller's own district/block.
 *
 * Returns the survey row so callers don't have to fetch it twice.
 */
async function loadSurveyInScope(user, surveyId) {
  const [[survey]] = await pool.query('SELECT * FROM surveys WHERE survey_id = ?', [surveyId]);
  if (!survey) return { error: { status: 404, message: 'Survey not found' } };
  const denied = outOfScope(user, survey);
  return denied ? { error: denied } : { survey };
}

/**
 * GET /api/validation/shgs?village_id=...
 *
 * SHG dropdown for one village, each labelled with its affected/total member
 * counts. Scoped to the village, so unlike the /records aggregates this stays
 * a small, indexed query.
 */
router.get(
  '/shgs',
  asyncHandler(async (req, res) => {
    const { village_id } = req.query;
    if (!village_id) return res.status(400).json({ error: 'village_id required' });

    const [[village]] = await pool.query(
      'SELECT village_id, block_id, district_id FROM villages WHERE village_id = ?',
      [village_id]
    );
    if (!village) return res.status(404).json({ error: 'Village not found' });
    const denied = outOfScope(req.user, village);
    if (denied) return res.status(denied.status).json({ error: denied.message });

    const [rows] = await pool.query(
      `SELECT sh.shg_code, sh.shg_name,
              COALESCE(ms.total_members, 0)    AS total_members,
              COALESCE(ms.affected_members, 0) AS affected_members
       FROM shg sh
       LEFT JOIN (
         SELECT m.shg_code AS geo_id,
                COUNT(*) AS total_members,
                SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected_members
         FROM members m
         WHERE m.shg_code IN (SELECT shg_code FROM shg WHERE village_id = ?)
         GROUP BY m.shg_code
       ) ms ON ms.geo_id = sh.shg_code
       WHERE sh.village_id = ?
       ORDER BY sh.shg_name`,
      [village_id, village_id]
    );
    res.json(rows);
  })
);

/**
 * GET /api/validation/shg?shg_code=...
 *
 * Resolve one SHG code straight to its identity and geography, so the page's
 * "Search by SHG Code" box can jump to a member list without walking the
 * GP -> Village -> SHG dropdowns.
 *
 * Exact match on the code rather than a LIKE search: an SHG code is something
 * the user copies from a report or a roster, and a prefix search over 364k rows
 * would return a picklist nobody asked for. A wrong code gets a clear 404.
 *
 * The names come back too because a search result has none of the drilldown's
 * context — without them the table would appear with no indication of which
 * village's SHG is on screen.
 */
router.get(
  '/shg',
  asyncHandler(async (req, res) => {
    const shg_code = (req.query.shg_code || '').trim();
    if (!shg_code) return res.status(400).json({ error: 'shg_code required' });

    const [[shg]] = await pool.query(
      `SELECT sh.shg_code, sh.shg_name,
              sh.district_id, sh.block_id, sh.panchayat_id, sh.village_id,
              d.district_name, b.block_name, p.panchayat_name, v.village_name,
              COALESCE(ms.total_members, 0)    AS total_members,
              COALESCE(ms.affected_members, 0) AS affected_members
       FROM shg sh
       LEFT JOIN districts  d ON d.district_id  = sh.district_id
       LEFT JOIN blocks     b ON b.block_id     = sh.block_id
       LEFT JOIN panchayats p ON p.panchayat_id = sh.panchayat_id
       LEFT JOIN villages   v ON v.village_id   = sh.village_id
       LEFT JOIN (
         SELECT m.shg_code AS geo_id,
                COUNT(*) AS total_members,
                SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected_members
         FROM members m
         WHERE m.shg_code = ?
         GROUP BY m.shg_code
       ) ms ON ms.geo_id = sh.shg_code
       WHERE sh.shg_code = ?`,
      [shg_code, shg_code]
    );
    if (!shg) return res.status(404).json({ error: `No SHG found with code ${shg_code}` });
    const denied = outOfScope(req.user, shg);
    if (denied) return res.status(denied.status).json({ error: denied.message });

    res.json(shg);
  })
);

/**
 * GET /api/validation/members?shg_code=...
 *
 * The affected members of one SHG with their latest survey's loss figures and
 * current validation decision — one row per member for the table.
 *
 * Only flood_affected = 1 members are listed: validation is a review of survey
 * data, and members tagged Not Affected or untagged have none to review.
 *
 * The survey join picks the newest row per member rather than joining `surveys`
 * directly — `surveys` has no unique key on member_code, and 137 members
 * currently hold more than one completed row, which would list them twice.
 */
router.get(
  '/members',
  asyncHandler(async (req, res) => {
    const { shg_code } = req.query;
    if (!shg_code) return res.status(400).json({ error: 'shg_code required' });

    const [[shg]] = await pool.query('SELECT shg_code, block_id, district_id FROM shg WHERE shg_code = ?', [shg_code]);
    if (!shg) return res.status(404).json({ error: 'SHG not found' });
    const denied = outOfScope(req.user, shg);
    if (denied) return res.status(denied.status).json({ error: denied.message });

    const [rows] = await pool.query(
      `SELECT m.member_code, m.member_name, m.phone_no, m.flood_affected, m.mmua_grant,
              ls.survey_id, ls.survey_date, ls.survey_status,
              COALESCE(ls.agriculture_total_loss_amount, 0) AS agriculture_total_loss,
              COALESCE(ls.enterprise_total_loss_amount, 0)  AS enterprise_total_loss,
              COALESCE(ls.livestock_total_loss_amount, 0)   AS livestock_total_loss,
              COALESCE(ls.shg_loan_outstanding, 0) + COALESCE(ls.bank_loan_outstanding, 0) +
              COALESCE(ls.pmfme_outstanding, 0) + COALESCE(ls.cef_outstanding, 0) +
              COALESCE(ls.agey_outstanding, 0)              AS total_outstanding_loan,
              COALESCE(ls.validate, 0) AS validate, ls.remarks, ls.verified_by, ls.validationdate,
              u.name AS verified_by_name
       FROM members m
       LEFT JOIN (
         SELECT s1.* FROM surveys s1
         INNER JOIN (
           SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
         ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id
       ) ls ON ls.member_code = m.member_code
       LEFT JOIN users u ON u.user_id = ls.verified_by
       WHERE m.shg_code = ? AND m.flood_affected = 1
       ORDER BY m.member_name`,
      [shg_code]
    );
    res.json(rows);
  })
);

/**
 * GET /api/validation/survey/:id
 *
 * One survey in full, plus resolved geography names and the validating admin's
 * name, for the View dialog. Same shape as /surveys/:id/detail with the
 * validation fields added, kept here so the cadre-facing endpoint does not grow
 * a join it has no use for.
 */
router.get(
  '/survey/:id',
  asyncHandler(async (req, res) => {
    const { survey, error } = await loadSurveyInScope(req.user, req.params.id);
    if (error) return res.status(error.status).json({ error: error.message });

    const [[row]] = await pool.query(
      `SELECT s.*, COALESCE(s.validate, 0) AS validate,
              d.district_name, b.block_name, p.panchayat_name, v.village_name,
              m.flood_affected, m.mmua_grant, m.phone_no,
              u.name AS verified_by_name, u.role AS verified_by_role
       FROM surveys s
       LEFT JOIN districts d ON d.district_id = s.district_id
       LEFT JOIN blocks b ON b.block_id = s.block_id
       LEFT JOIN panchayats p ON p.panchayat_id = s.panchayat_id
       LEFT JOIN villages v ON v.village_id = s.village_id
       LEFT JOIN members m ON m.member_code = s.member_code
       LEFT JOIN users u ON u.user_id = s.verified_by
       WHERE s.survey_id = ?`,
      [survey.survey_id]
    );
    res.json(row);
  })
);

/**
 * POST /api/validation/survey/:id  { decision: 'approve'|'reject'|'correction', remarks }
 *
 * Records a Block Admin's decision. Rejecting requires one of REJECT_REMARKS;
 * approving clears any remark left over from an earlier pass, so an approved
 * survey never carries a stale reason.
 *
 * Approve (1) and Reject (2) are FINAL — a second attempt returns 409 rather
 * than overwriting, so a signed-off survey cannot be quietly flipped (or
 * re-signed under a different admin's name) after the fact. Undoing one goes
 * through the District Admin's reset.
 *
 * Need Correction (3) is deliberately NOT final. It means "I am about to fix
 * this survey myself", and the whole point is that the Block Admin edits the
 * record and then Approves it. Making it final would strand every corrected
 * survey waiting on a District Admin reset. It still stamps verified_by and
 * validationdate so the correction is attributable.
 */
const DECISIONS = { approve: 1, reject: 2, correction: 3 };

router.post(
  '/survey/:id',
  requireRole('block_admin'),
  asyncHandler(async (req, res) => {
    const { decision, remarks } = req.body || {};
    if (!(decision in DECISIONS)) {
      return res.status(400).json({ error: `decision must be one of: ${Object.keys(DECISIONS).join(', ')}` });
    }
    if (decision === 'reject' && !REJECT_REMARKS.includes(remarks)) {
      return res.status(400).json({ error: `Remarks must be one of: ${REJECT_REMARKS.join(', ')}` });
    }

    const { survey, error } = await loadSurveyInScope(req.user, req.params.id);
    if (error) return res.status(error.status).json({ error: error.message });

    const already = Number(survey.validate || 0);
    if (already === 1 || already === 2) {
      return res.status(409).json({
        error: `This survey has already been ${already === 1 ? 'Approved' : 'Rejected'}. ` +
          'Ask your District Admin to reset it before validating again.',
      });
    }

    // Only a rejection carries a chosen remark. A correction records its own
    // fixed label so the column says why the survey is in that state, and an
    // approval clears the field outright.
    const storedRemarks = decision === 'reject' ? remarks : decision === 'correction' ? 'Need Correction' : null;

    await pool.query(
      'UPDATE surveys SET validate = ?, remarks = ?, verified_by = ?, validationdate = NOW() WHERE survey_id = ?',
      [DECISIONS[decision], storedRemarks, req.user.id, survey.survey_id]
    );

    const [[updated]] = await pool.query(
      `SELECT s.survey_id, COALESCE(s.validate, 0) AS validate, s.remarks, s.verified_by, s.validationdate,
              u.name AS verified_by_name
       FROM surveys s LEFT JOIN users u ON u.user_id = s.verified_by
       WHERE s.survey_id = ?`,
      [survey.survey_id]
    );
    res.json(updated);
  })
);

/**
 * DELETE /api/validation/survey/:id  — District Admin resets a decision.
 *
 * Returns the survey to "not validated yet", which also hands editing rights
 * back to the cadre. validate is set to 0 rather than NULL so the write is
 * valid whether the column is nullable or NOT NULL (see migration 025).
 */
router.delete(
  '/survey/:id',
  requireRole('district_admin'),
  asyncHandler(async (req, res) => {
    const { survey, error } = await loadSurveyInScope(req.user, req.params.id);
    if (error) return res.status(error.status).json({ error: error.message });

    await pool.query(
      'UPDATE surveys SET validate = 0, remarks = NULL, verified_by = NULL, validationdate = NULL WHERE survey_id = ?',
      [survey.survey_id]
    );
    res.json({ survey_id: Number(survey.survey_id), validate: 0, remarks: null, verified_by: null, validationdate: null });
  })
);

module.exports = router;
