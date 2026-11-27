'use strict';

const express = require('express');
const pool = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');
const { LOOKUPS, isValidLookup } = require('../config/restorationLookups');
const { RABI_CROPS } = require('../config/rabiCrops');
const { SELECT_FRAGMENT, buildSurveyDetail } = require('../config/surveyDetail');

const router = express.Router();
router.use(verifyToken);

/**
 * Restoration planning — Post-Flood Rabi, Livestock & Fishery recovery.
 *
 * Implements the household planning sheet in
 * Docs/Post_Flood_Rabi_Livestock_Fishery_Data_Collection.xlsx.
 *
 * ELIGIBILITY, applied identically by every endpoint here:
 *     members.flood_affected = 1  AND  the member's latest survey has validate = 1
 *
 * Written once and reused so the cascade counts, the member list and the save
 * guard cannot disagree — otherwise a cadre sees a member listed and is then
 * refused on save.
 *
 * FIELD KINDS
 *   derived  - read live from members/surveys, never accepted from the client.
 *              Storing a copy would let it drift from the survey it came from,
 *              and the survey is the record of what was actually lost.
 *   entered  - the cadre fills these; ALL are mandatory (see REQUIRED below).
 *   computed - estimated_agri_loss, from the survey's own crop particulars.
 *
 * total_estimated_loss, loss_support_gap and the Priority Rank derived from
 * them (RANK() over loss_support_gap, computed on read — never stored) were
 * retired along with sections E and F and are gone from the table (migration
 * 035). There is nothing left on a plan to rank households against.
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

const ELIGIBLE_WHERE = 'WHERE m.flood_affected = 1 AND s.validate = 1';

// members geography is patchy; the SHG is the reliable fallback, as in /records.
const GP = 'COALESCE(m.panchayat_id, sh.panchayat_id)';
const VILLAGE = 'COALESCE(m.village_id, sh.village_id)';

// The five livestock kinds the survey records, with the label the sheet uses.
const LIVESTOCK = [
  ['livestock_cow', 'Cattle'],
  ['livestock_pig', 'Pig'],
  ['livestock_goat', 'Goat'],
  ['livestock_backyard_chicken', 'Backyard Chicken'],
  ['livestock_broiler', 'Broiler'],
];
/**
 * Estimated Agri Loss = the four crop particulars, NOT
 * agriculture_total_loss_amount.
 *
 * Verified against all 96,679 agriculture-affected surveys: that column equals
 * these four PLUS agriculture_fishery_loss_amount. Using it here while the
 * sheet's total also adds the fishery figure would have counted fishery
 * twice. Summing the particulars keeps agriculture and fishery disjoint,
 * which is what the sheet's original AP = agri + livestock + fish formula
 * assumed — that combined total (and the Loss-Support Gap and Priority Rank
 * built on it) is gone now, but estimated_agri_loss itself is still shown to
 * the cadre and still has to mean what it says.
 */
const AGRI_PARTICULARS = [
  'agriculture_paddy_loss_amount',
  'agriculture_vegetables_loss_amount',
  'agriculture_horticulture_loss_amount',
  'agriculture_bee_keeping_loss_amount',
];
const AGRI_PARTICULAR_SUM = AGRI_PARTICULARS.map((c) => `COALESCE(s.${c}, 0)`).join(' + ');

const LOAN_COLS = [
  'shg_loan_outstanding', 'bank_loan_outstanding', 'pmfme_outstanding',
  'cef_outstanding', 'agey_outstanding',
];

/**
 * Everything the sheet derives rather than asks for.
 *
 * "Livestock Type Lost" and "Number Lost" are the COMBINED figures the brief
 * asks for: the survey stores five separate counts, the sheet wants one list
 * and one total, so they are folded here rather than in the client.
 */
const DERIVED_SELECT = `
  m.member_code, m.member_name, m.relation_name AS spouse_name,
  m.social_category AS category, m.phone_no, m.mmua_grant,
  sh.shg_name, m.shg_code, m.district_id, m.block_id,
  ${GP} AS panchayat_id, ${VILLAGE} AS village_id,
  d.district_name, b.block_name, p.panchayat_name, v.village_name,
  s.survey_id, s.survey_date,
  COALESCE(s.area_affected_bigha, 0)                 AS flood_affected_land_bigha,
  ${AGRI_PARTICULAR_SUM}                             AS survey_agri_loss,
  ${LIVESTOCK.map(([c]) => `COALESCE(s.${c}, 0)`).join(' + ')} AS livestock_number_lost,
  CONCAT_WS(', ',
    ${LIVESTOCK.map(([c, lbl]) => `CASE WHEN COALESCE(s.${c},0) > 0 THEN '${lbl}' END`).join(',\n    ')}
  ) AS livestock_type_lost,
  COALESCE(s.livestock_total_loss_amount, 0)         AS livestock_lost_value,
  COALESCE(s.agriculture_fishery_pond_area_bigha, 0) AS pond_area_bigha,
  COALESCE(s.agriculture_fishery_loss_amount, 0)     AS fish_loss_value,
  ${LOAN_COLS.map((c) => `COALESCE(s.${c}, 0)`).join(' + ')} AS existing_debt`;

/**
 * The derived block plus every damage column from the survey.
 *
 * Only the single-member fetch uses this: it adds ~78 columns, which is the
 * whole point when one household is open, and pure waste on an SHG list of
 * thirty. The list keeps DERIVED_SELECT.
 */
const DETAIL_SELECT = `${DERIVED_SELECT},
  ${SELECT_FRAGMENT}`;

const DERIVED_JOINS = `
  LEFT JOIN districts  d ON d.district_id  = m.district_id
  LEFT JOIN blocks     b ON b.block_id     = m.block_id
  LEFT JOIN panchayats p ON p.panchayat_id = ${GP}
  LEFT JOIN villages   v ON v.village_id   = ${VILLAGE}`;

/** Cadres are pinned to their own block; admins see everything, read-only. */
function blockScope(req, params) {
  if (req.user.role !== 'cadre') return '';
  params.push(req.user.block_id);
  return 'AND m.block_id = ?';
}

// ---------------------------------------------------------------- lookups ---

router.get('/lookups', (req, res) =>
  res.json({ ...LOOKUPS, rabi_crops: RABI_CROPS })
);

// ------------------------------------------- selection: GP > Village > SHG ---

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
              COUNT(DISTINCT r.member_code) AS planned_members
       ${ELIGIBLE_FROM}
       LEFT JOIN restorations r ON r.member_code = m.member_code
       ${ELIGIBLE_WHERE} ${scope} AND ${VILLAGE} = ?
       GROUP BY m.shg_code
       ORDER BY shg_name`,
      params
    );
    res.json(rows);
  })
);

// --------------------------------------------------------------- members ----

router.get(
  '/members',
  asyncHandler(async (req, res) => {
    const { shg_code } = req.query;
    if (!shg_code) return res.status(400).json({ error: 'shg_code required' });
    const params = [];
    const scope = blockScope(req, params);
    params.push(shg_code);
    const [rows] = await pool.query(
      `SELECT ${DERIVED_SELECT},
              r.restoration_id, r.updated_at AS planned_at
       ${ELIGIBLE_FROM}
       ${DERIVED_JOINS}
       LEFT JOIN restorations r ON r.member_code = m.member_code
       ${ELIGIBLE_WHERE} ${scope} AND m.shg_code = ?
       ORDER BY m.member_name`,
      params
    );
    res.json(rows);
  })
);

/**
 * One member: the derived block, plus any saved plan.
 *
 * `restoration` is null when nothing is saved yet — that is the normal case for
 * most members, and a 404 would put a red line in the browser console for it.
 */
router.get(
  '/member/:member_code',
  asyncHandler(async (req, res) => {
    const params = [];
    const scope = blockScope(req, params);
    params.push(req.params.member_code);
    const [[member]] = await pool.query(
      `SELECT ${DETAIL_SELECT}
       ${ELIGIBLE_FROM} ${DERIVED_JOINS}
       ${ELIGIBLE_WHERE} ${scope} AND m.member_code = ?`,
      params
    );
    if (!member) return res.status(404).json({ error: 'Member is not eligible for restoration' });
    const [[restoration]] = await pool.query(
      'SELECT * FROM restorations WHERE member_code = ?', [req.params.member_code]
    );
    res.json({
      member,
      survey_detail: buildSurveyDetail(member),
      restoration: restoration || null,
    });
  })
);

// ------------------------------------------------------------------ save ----

/**
 * Every entered field. `lookup` names the controlled vocabulary it must belong
 * to.
 *
 * ALL are mandatory, including for members whose survey recorded nothing in
 * that category — this is a recovery plan, not a copy of the damage report, so
 * a blank is refused rather than defaulted to zero.
 */
/** Flat set of every crop name the lookup offers, for validating the slots. */
const RABI_CROP_NAMES = new Set(RABI_CROPS.flatMap((g) => g.crops.map((c) => c.name)));

/**
 * "No crop for this slot." A first-class answer rather than a blank, so a plan
 * distinguishes "deliberately none" from "not filled in yet". Unlike a real
 * crop it may appear in several slots at once.
 */
const NOT_APPLICABLE = 'N/A';

const CROP_SLOTS = [
  'proposed_rabi_crop_1', 'proposed_rabi_crop_2', 'proposed_rabi_crop_3',
  'proposed_rabi_crop_4', 'proposed_rabi_crop_5',
];

/**
 * The Livestock section (shed/shelter damage and its repair cost) was removed
 * from the form. Those two columns stay in the table, and every save writes
 * NULL to them explicitly — see the POST handler — so a plan saved before the
 * removal cannot keep a repair figure its form no longer shows.
 */

/**
 * Restocking — per-animal intent, the computed requirement, and its cost — is
 * no longer part of the Livestock section. Gone from the table (migration 035).
 */

/**
 * Asked only when Pond Damage Type is something other than "None".
 *
 * Fish Stock Lost and a rupee estimate for restocking are gone from the table
 * entirely (migration 035) — fishery_restocking_unit/_qty below record a
 * QUANTITY instead, which is what the plan now tracks.
 *
 * fishery_restocking_qty is NOT in this list: it has its own, narrower gate —
 * see where it is validated further down — because it depends on a unit
 * having actually been picked, not just on the pond being damaged.
 */
const FISHERY_CONDITIONAL = [
  ['pond_repair_cost', 'num'],
  ['fishery_restocking_unit', 'text', 'fishery_restocking_unit'],
];

/**
 * Relief/Compensation, its source, SHG Savings, Priority Need (and what it was
 * for), Scheme Linkage and Remarks — sections E and F in full — were retired
 * from the form first, and are now dropped from the table outright (migration
 * 035). There is no longer a conditional group, a "ruled out by" list, or a
 * follow-up-items block for any of them to keep in step with.
 */

/**
 * The fields still unconditionally mandatory. Everything that used to be here
 * and no longer is has either moved to OPTIONAL_FIELDS below or been dropped
 * from the table outright (Livestock restocking, the fishery cost figure,
 * and everything behind sections E and F — see the migration 033/034/035
 * comments near OPTIONAL_FIELDS and FISHERY_CONDITIONAL).
 */
const REQUIRED = [
  ['primary_occupation', 'text', 'primary_occupation'],
  ['total_landholding_bigha', 'num'],
  ['cultivable_land_bigha', 'num'],
  ['land_damage_type', 'text', 'land_damage_type'],
  // Still called seed_stock_available in the database and in this file — only
  // its on-screen label changed, to "Seed Required" — because the question is
  // the same one, and this answer is now also what gates the Rabi crop slots
  // below: 'Yes' enables them, 'No' means there is no cropping plan to record.
  ['seed_stock_available', 'text', 'seed_stock_available'],
  // estimated_agri_loss is NOT here: it is derived from the survey's
  // agriculture_total_loss_amount, so the cadre cannot type a different figure
  // than the one the damage report recorded.
  ['proposed_rabi_area_bigha', 'num'],
  // The fishery detail fields are NOT here — see FISHERY_CONDITIONAL below,
  // asked only when the pond is actually damaged.
  ['pond_damage_type', 'text', 'pond_damage_type'],
];

/**
 * Fields the form still shows and still accepts, but no longer forces.
 *
 * Each was mandatory only because the form asked for it unconditionally; now
 * that it does not, a blank has to be a legitimate answer rather than a
 * refusal. Anything actually SENT is still validated the same way a required
 * field would be — optional is not the same as unchecked.
 *
 * Empty: every field that was ever optional here — the four A./B. fields
 * migration 033 dropped, working_adults which migration 034 then dropped too,
 * and relief_compensation_received/shg_savings_available/priority_need/
 * scheme_linkage/remarks (sections E and F) which migration 035 dropped —
 * has been removed from the table outright. A field on this plan is now
 * either REQUIRED above or does not exist. Kept as an array, rather than
 * removed, so the loop that reads it (and takeOptionalField) keep working
 * unchanged if a future field is ever made optional instead of mandatory.
 */
const OPTIONAL_FIELDS = [];

const LABEL = (f) => f.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * Validate one field off the request and write it into `row`.
 *
 * Returns an error body when it fails, or null on success — shared by the
 * always-required list and the conditional groups so both enforce identical
 * rules rather than drifting apart.
 */
function takeField(body, row, field, kind, lookup) {
  const raw = body[field];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { error: `${LABEL(field)} is required`, field };
  }
  if (lookup && !isValidLookup(lookup, String(raw))) {
    return { error: `${LABEL(field)}: "${raw}" is not a valid option`, field };
  }
  if (kind === 'int' || kind === 'num') {
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0) {
      return { error: `${LABEL(field)} must be a number of 0 or more`, field };
    }
    if (kind === 'int' && !Number.isInteger(v)) {
      return { error: `${LABEL(field)} must be a whole number`, field };
    }
    row[field] = v;
  } else {
    row[field] = String(raw).trim().slice(0, 500);
  }
  return null;
}

/**
 * Like takeField, but a blank is accepted rather than refused — most
 * submissions will not carry this field at all now that its section is
 * optional or retired. Anything that IS sent is still validated in full;
 * "optional" does not mean "unchecked".
 */
function takeOptionalField(body, row, field, kind, lookup) {
  const raw = body[field];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    row[field] = null;
    return null;
  }
  return takeField(body, row, field, kind, lookup);
}

router.post(
  '/',
  requireRole('cadre'),
  asyncHandler(async (req, res) => {
    const { member_code } = req.body;
    if (!member_code) return res.status(400).json({ error: 'member_code required' });

    // Re-read eligibility and every derived figure from the database. Nothing
    // derived is taken from the request: the client displays those values but
    // must not be able to set them.
    const params = [member_code];
    const cadreScope = req.user.role === 'cadre' ? 'AND m.block_id = ?' : '';
    if (cadreScope) params.push(req.user.block_id);
    // DETAIL_SELECT, not DERIVED_SELECT: the save reads the member's approved
    // survey figures from the same row the form was opened against.
    const [[member]] = await pool.query(
      `SELECT ${DETAIL_SELECT}
       ${ELIGIBLE_FROM} ${DERIVED_JOINS}
       ${ELIGIBLE_WHERE} AND m.member_code = ? ${cadreScope}`,
      params
    );
    // One message for "no such member", "not flood-affected", "survey not
    // approved" and "not your block" — a cadre has no business telling them apart.
    if (!member) return res.status(404).json({ error: 'Member is not eligible for restoration' });

    const row = {};
    for (const [field, kind, lookup] of REQUIRED) {
      const err = takeField(req.body, row, field, kind, lookup);
      if (err) return res.status(400).json(err);
    }
    for (const [field, kind, lookup] of OPTIONAL_FIELDS) {
      const err = takeOptionalField(req.body, row, field, kind, lookup);
      if (err) return res.status(400).json(err);
    }

    // ---- proposed Rabi crops: only when seed is required at all ----
    //
    // Seed Required = 'No' means there is no cropping plan to record, so the
    // five slots — and the quantity that goes with each — are not asked and
    // store NULL, not "N/A". "N/A" is itself a real, chosen answer for a slot
    // that WAS asked about and deliberately left empty; a slot never asked
    // about at all is a different thing.
    //
    // Quantity is stored in kg (migration 036) though the cadre types it in
    // grams — the client does that conversion before this field ever reaches
    // the server, and posts the already-converted kg number under
    // `${f}_qty_kg`. This route just validates and stores a number; it has no
    // idea grams were ever involved.
    if (row.seed_stock_available !== 'Yes') {
      for (const f of CROP_SLOTS) {
        row[f] = null;
        row[`${f}_qty_kg`] = null;
      }
      row.proposed_rabi_crop = null;
    } else {
      // Five crop slots, every one answered explicitly. NOT_APPLICABLE is a
      // valid answer and — unlike a real crop — may repeat, since "no fifth
      // crop" and "no fourth crop" are both legitimate at once. A real crop
      // may be chosen only once: the same crop in two slots is a data-entry
      // slip, not a plan.
      const chosen = [];
      for (const f of CROP_SLOTS) {
        const raw = req.body[f];
        if (raw === undefined || raw === null || String(raw).trim() === '') {
          return res.status(400).json({ error: `${LABEL(f)} is required`, field: f });
        }
        const v = String(raw).trim().slice(0, 120);
        if (v !== NOT_APPLICABLE && !RABI_CROP_NAMES.has(v)) {
          return res.status(400).json({ error: `${LABEL(f)}: "${v}" is not a valid Rabi crop`, field: f });
        }
        if (v !== NOT_APPLICABLE && chosen.includes(v)) {
          return res.status(400).json({ error: `${LABEL(f)}: "${v}" is already chosen in another slot`, field: f });
        }
        chosen.push(v);
        row[f] = v;

        // Quantity is asked only for a slot that actually holds a crop — there
        // is nothing to weigh out for a slot recorded as N/A.
        const qtyField = `${f}_qty_kg`;
        if (v === NOT_APPLICABLE) {
          row[qtyField] = null;
          continue;
        }
        const err = takeField(req.body, row, qtyField, 'num');
        if (err) return res.status(400).json(err);
      }
      // The combined column every existing reader (exports, reports) still
      // uses. Written here, never accepted from the client. N/A slots are left
      // out — the combined value lists the crops actually planned, and reads
      // "N/A" only when none were.
      const planned = chosen.filter((c) => c !== NOT_APPLICABLE);
      row.proposed_rabi_crop = planned.length ? planned.join(' + ') : NOT_APPLICABLE;
    }

    // ---- livestock ----
    //
    // ---- livestock: removed from the form ----
    //
    // Shed/Shelter Damage and Shed Repair Cost are no longer asked. Written as
    // NULL explicitly on every save, not just left out: the upsert below only
    // touches columns present in `row`, so a plan saved before this section was
    // removed would otherwise keep its old shed figures indefinitely.
    row.shed_shelter_damage = null;
    row.shed_repair_cost = null;

    // ---- fishery: only asked when the pond is damaged ----
    //
    // Fish Stock Lost and a rupee restocking estimate are gone from the table
    // entirely (migration 035) — the plan records a QUANTITY instead
    // (fishery_restocking_unit/_qty, in FISHERY_CONDITIONAL).
    for (const [field, kind, lookup] of FISHERY_CONDITIONAL) {
      if (row.pond_damage_type === 'None') { row[field] = null; continue; }
      const err = takeField(req.body, row, field, kind, lookup);
      if (err) return res.status(400).json(err);
    }
    // Quantity depends on a unit having actually been picked, not just on the
    // pond being damaged — there is nothing to weigh or count in Unit/Kg
    // before the cadre has said which one they mean.
    if (row.pond_damage_type === 'None' || !row.fishery_restocking_unit) {
      row.fishery_restocking_qty = null;
    } else {
      const err = takeField(req.body, row, 'fishery_restocking_qty', 'num');
      if (err) return res.status(400).json(err);
    }

    // ---- the land figures have to be consistent with each other ----
    //
    // Cultivable land is a PART of the holding, and both the crop lost and the
    // rabi area are parts of the cultivable land. Without these a plan can
    // claim to be planting more ground than the household owns, which reads as
    // a real requirement to whoever allocates against it.
    const area = (f) => Number(row[f] || 0);
    if (area('cultivable_land_bigha') >= area('total_landholding_bigha')) {
      return res.status(400).json({
        error: `Cultivable Land (${area('cultivable_land_bigha')} bigha) must be less than Total Landholding (${area('total_landholding_bigha')} bigha)`,
        field: 'cultivable_land_bigha',
      });
    }
    if (area('proposed_rabi_area_bigha') > area('cultivable_land_bigha')) {
      return res.status(400).json({
        error: `Proposed Rabi Area (${area('proposed_rabi_area_bigha')} bigha) cannot exceed Cultivable Land (${area('cultivable_land_bigha')} bigha)`,
        field: 'proposed_rabi_area_bigha',
      });
    }

    // Estimated Agri Loss is the survey's own agriculture total, never typed.
    row.estimated_agri_loss = Number(member.survey_agri_loss || 0);

    Object.assign(row, {
      member_code: member.member_code,
      survey_id: member.survey_id,
      district_id: member.district_id,
      block_id: member.block_id,
      panchayat_id: member.panchayat_id,
      village_id: member.village_id,
      shg_code: member.shg_code,
      created_by: req.user.id,
    });

    const cols = Object.keys(row);
    const updates = cols
      .filter((c) => c !== 'member_code' && c !== 'created_by')
      .map((c) => `\`${c}\` = VALUES(\`${c}\`)`)
      .join(', ');
    await pool.query(
      `INSERT INTO restorations (${cols.map((c) => `\`${c}\``).join(',')})
       VALUES (${cols.map(() => '?').join(',')})
       ON DUPLICATE KEY UPDATE ${updates}`,
      cols.map((c) => row[c])
    );

    const [[saved]] = await pool.query('SELECT * FROM restorations WHERE member_code = ?', [member_code]);
    res.status(201).json(saved);
  })
);

module.exports = router;
