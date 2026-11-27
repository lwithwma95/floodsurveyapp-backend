'use strict';

const express = require('express');
const pool = require('../config/db');
const { verifyToken, scopeFilter, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();
router.use(verifyToken);

const SURVEY_FIELDS = [
  'survey_date',
  'district_id',
  'block_id',
  'panchayat_id',
  'village_id',
  'clf_code',
  'vo_code',
  'shg_code',
  'shg_name',
  'member_code',
  'member_name',
  'member_id',
  'mobile_number',
  'survey_status',
  'surveyor_name',
  'surveyor_contact',
  'designation',
  'agriculture_affected',
  'area_affected_bigha',
  'agriculture_paddy_affected',
  'agriculture_paddy_loss_amount',
  'agriculture_paddy_loss_percent',
  'agriculture_vegetables_affected',
  'agriculture_vegetables_loss_amount',
  'agriculture_vegetables_loss_percent',
  'agriculture_horticulture_affected',
  'agriculture_horticulture_loss_amount',
  'agriculture_horticulture_loss_percent',
  'agriculture_bee_keeping_affected',
  'agriculture_bee_keeping_loss_amount',
  'agriculture_bee_keeping_loss_percent',
  'agriculture_fishery_affected',
  'agriculture_fishery_pond_area_bigha',
  'agriculture_fishery_loss_amount',
  'agriculture_fishery_loss_percent',
  'agriculture_total_loss_amount',
  'agriculture_avg_loss_percent',
  'enterprise_affected',
  'enterprise_handloom_affected',
  'enterprise_handloom_ep_type',
  'enterprise_handloom_product_loss_amount',
  'enterprise_handloom_machinery_loss_amount',
  'enterprise_food_processing_affected',
  'enterprise_food_processing_ep_type',
  'enterprise_food_processing_product_loss_amount',
  'enterprise_food_processing_machinery_loss_amount',
  'enterprise_shop_affected',
  'enterprise_shop_ep_type',
  'enterprise_shop_product_loss_amount',
  'enterprise_shop_machinery_loss_amount',
  'enterprise_agey_vehicle_affected',
  'enterprise_agey_vehicle_loss_amount',
  'enterprise_sakhi_express_affected',
  'enterprise_sakhi_express_loss_amount',
  'enterprise_total_loss_amount',
  'livestock_cow',
  'livestock_cow_before_flood',
  'livestock_cow_loss_amount',
  'livestock_pig',
  'livestock_pig_before_flood',
  'livestock_pig_loss_amount',
  'livestock_goat',
  'livestock_goat_before_flood',
  'livestock_goat_loss_amount',
  'livestock_backyard_chicken',
  'livestock_backyard_chicken_before_flood',
  'livestock_backyard_chicken_loss_amount',
  'livestock_broiler',
  'livestock_broiler_before_flood',
  'livestock_broiler_loss_amount',
  'livestock_total_loss_amount',
  'livestock_loss_percent',
  'shg_loan_individual',
  'shg_loan_outstanding',
  'bank_loan_individual',
  'bank_name',
  'bank_loan_outstanding',
  'pmfme_loan',
  'pmfme_outstanding',
  'pmfme_bank_name',
  'cef_loan',
  'cef_outstanding',
  'agey_loan',
  'agey_outstanding',
];

function pickFields(body) {
  const values = {};
  for (const f of SURVEY_FIELDS) {
    if (body[f] !== undefined) values[f] = body[f];
  }
  return values;
}

// GET /api/surveys/existing?member_code=... - used by the cadre form to avoid duplicates
router.get(
  '/existing',
  asyncHandler(async (req, res) => {
    const { member_code } = req.query;
    if (!member_code) return res.status(400).json({ error: 'member_code required' });
    const [rows] = await pool.query('SELECT * FROM surveys WHERE member_code = ? ORDER BY survey_id DESC LIMIT 1', [
      member_code,
    ]);
    res.json(rows[0] || null);
  })
);

// GET /api/surveys - scoped, filterable list
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { district_id, block_id, panchayat_id, village_id, search, page = 1, page_size = 25 } = req.query;
    const scope = scopeFilter(req.user);
    const clauses = [scope.clause];
    const params = [...scope.params];

    if (district_id) {
      clauses.push('district_id = ?');
      params.push(district_id);
    }
    if (block_id) {
      clauses.push('block_id = ?');
      params.push(block_id);
    }
    if (panchayat_id) {
      clauses.push('panchayat_id = ?');
      params.push(panchayat_id);
    }
    if (village_id) {
      clauses.push('village_id = ?');
      params.push(village_id);
    }
    if (req.user.role === 'cadre') {
      clauses.push('surveyed_by = ?');
      params.push(req.user.id);
    }
    if (search) {
      clauses.push('(member_name LIKE ? OR shg_name LIKE ? OR mobile_number LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const where = clauses.join(' AND ');
    const limit = Math.min(Number(page_size) || 25, 200);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const [countRows] = await pool.query(`SELECT COUNT(*) AS total FROM surveys WHERE ${where}`, params);
    const [rows] = await pool.query(`SELECT * FROM surveys WHERE ${where} ORDER BY survey_id DESC LIMIT ? OFFSET ?`, [
      ...params,
      limit,
      offset,
    ]);
    res.json({ total: countRows[0].total, page: Number(page), page_size: limit, rows });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query(
      // mmua_grant lives on members (it's a grant, not survey data), so it is
      // pulled in here to prefill the Loans step when editing a saved survey.
      `SELECT s.*, m.flood_affected, m.mmua_grant FROM surveys s LEFT JOIN members m ON m.member_code = s.member_code WHERE s.survey_id = ?`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  })
);

// GET /api/surveys/:id/detail - same survey row, plus resolved district/block/GP/
// village names, for the read-only "My Surveys" detail view.
router.get(
  '/:id/detail',
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query(
      `SELECT s.*, d.district_name, b.block_name, p.panchayat_name, v.village_name, m.flood_affected
       FROM surveys s
       LEFT JOIN districts d ON d.district_id = s.district_id
       LEFT JOIN blocks b ON b.block_id = s.block_id
       LEFT JOIN panchayats p ON p.panchayat_id = s.panchayat_id
       LEFT JOIN villages v ON v.village_id = s.village_id
       LEFT JOIN members m ON m.member_code = s.member_code
       WHERE s.survey_id = ?`,
      [req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  })
);

router.post(
  '/',
  requireRole('cadre'),
  asyncHandler(async (req, res) => {
    const values = pickFields(req.body);
    if (
      !values.district_id ||
      !values.block_id ||
      !values.panchayat_id ||
      !values.village_id ||
      !values.shg_code ||
      !values.member_code ||
      !values.member_name
    ) {
      return res.status(400).json({
        error: 'district_id, block_id, panchayat_id, village_id, shg_code, member_code, member_name are required',
      });
    }
    values.surveyed_by = req.user.id;
    if (!values.surveyor_name) values.surveyor_name = req.user.name;

    const cols = Object.keys(values);
    const placeholders = cols.map(() => '?').join(',');
    const [result] = await pool.query(
      `INSERT INTO surveys (${cols.map((c) => `\`${c}\``).join(',')}) VALUES (${placeholders})`,
      cols.map((c) => values[c])
    );
    const [rows] = await pool.query('SELECT * FROM surveys WHERE survey_id = ?', [result.insertId]);
    res.status(201).json(rows[0]);
  })
);

// Once a Block Admin has Approved (1) or Rejected (2) a survey it is frozen to
// the cadre — otherwise the record an admin signed off could be changed
// underneath them, and the validation would attest to data that no longer
// exists. A District Admin's Reset puts validate back to 0 and re-opens it.
//
// This guards the API rather than only hiding the button, because the cadre
// reaches an existing survey through MemberPicker's "Proceed", which PUTs
// survey_status = 2 here before the form ever renders.
//
// Only the cadre is blocked: pickFields cannot write the validation columns, so
// an admin editing through the same endpoint is not touching a decision.
const CADRE_LOCKED_MESSAGE =
  'This survey has already been validated by the Block Admin and can no longer be edited. ' +
  'Ask your District Admin to reset it if a change is needed.';

// Saving a survey that is flagged Need Correction (3) completes the loop: the
// Block Admin was sent here by Validation's "Proceed for Correction", so the
// act of saving IS the correction and the record becomes Approved under their
// name.
//
// Applied server-side rather than as a follow-up call from the form so it
// cannot be skipped by closing the tab mid-save, and folded into the SAME
// UPDATE as the survey fields rather than issued as a second statement — the
// surveys_history trigger inserts one row per UPDATE and its PRIMARY KEY is
// survey_id, so a second write in the same request would fail outright.
// surveys.remarks keeps the marker so the state is still recognisable at a
// glance (and so the form can tell a correction from an ordinary edit in the
// response), followed by the Block Admin's own note about what they changed.
// Sliced to the column's 255 chars; the textarea caps input at 200, so this
// only ever bites if the request did not come from the form.
const CORRECTED_PREFIX = 'Corrected by Block Admin';
const REMARKS_MAX = 255;

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const [[current]] = await pool.query('SELECT COALESCE(validate, 0) AS validate FROM surveys WHERE survey_id = ?', [
      req.params.id,
    ]);
    if (!current) return res.status(404).json({ error: 'Not found' });
    if (req.user.role === 'cadre' && (Number(current.validate) === 1 || Number(current.validate) === 2)) {
      return res.status(403).json({ error: CADRE_LOCKED_MESSAGE });
    }
    const correcting = req.user.role === 'block_admin' && Number(current.validate) === 3;

    // Required on the correction path: this write overwrites what a cadre
    // recorded in the field, so the record has to carry a reason. Enforced here
    // and not only by the disabled button, which a stale tab could get round.
    let correctionRemark = null;
    if (correcting) {
      const note = String(req.body.correction_remarks || '').trim();
      if (!note) return res.status(400).json({ error: 'Correction remarks are required.' });
      correctionRemark = `${CORRECTED_PREFIX}: ${note}`.slice(0, REMARKS_MAX);
    }

    const values = pickFields(req.body);
    const cols = Object.keys(values);
    if (cols.length === 0) return res.status(400).json({ error: 'No fields to update' });
    const setClause = cols.map((c) => `\`${c}\` = ?`).join(',');
    const correctionSet = correcting
      ? ', validate = 1, remarks = ?, verified_by = ?, validationdate = NOW()'
      : '';
    const correctionParams = correcting ? [correctionRemark, req.user.id] : [];
    await pool.query(`UPDATE surveys SET ${setClause}${correctionSet} WHERE survey_id = ?`, [
      ...cols.map((c) => values[c]),
      ...correctionParams,
      req.params.id,
    ]);
    const [rows] = await pool.query('SELECT * FROM surveys WHERE survey_id = ?', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  })
);

module.exports = router;
