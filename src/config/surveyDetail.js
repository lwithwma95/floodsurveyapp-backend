'use strict';

/**
 * The full damage picture from a member's approved survey, grouped to match the
 * Restoration form's sections.
 *
 * WHY: a cadre planning a household's recovery needs to see what that household
 * actually lost. Re-typing it would invite drift from the survey, which is the
 * record of record — so every figure here is read live and rendered read-only.
 *
 * COVERAGE CONTRACT
 * -----------------
 * `SHOWN` and `EXCLUDED` below must together account for EVERY column in the
 * surveys table. `.verify/e2e65.js` asserts exactly that against
 * information_schema, so a column added to surveys later fails the test until
 * it is deliberately placed in one list or the other. That is the mechanism
 * that keeps "no info is missed" true over time rather than just today.
 *
 * EXCLUDED holds columns shown elsewhere on the page already (geography, the
 * member's own identity), internal bookkeeping (row ids, audit stamps), and a
 * couple that are deliberately superseded by a figure computed here instead.
 */

// Agriculture: four particulars, each with an affected flag, an amount and a
// percent, plus the overall area/total/average.
const AGRI_PARTICULARS = [
  ['Paddy', 'agriculture_paddy'],
  ['Vegetables', 'agriculture_vegetables'],
  ['Horticulture', 'agriculture_horticulture'],
  ['Bee Keeping', 'agriculture_bee_keeping'],
];

// Livestock: five kinds, each with a before-flood count, a loss count and an
// amount. The label is the sheet's wording, not the column name.
const LIVESTOCK_KINDS = [
  ['Cattle', 'livestock_cow'],
  ['Pig', 'livestock_pig'],
  ['Goat', 'livestock_goat'],
  ['Backyard Chicken', 'livestock_backyard_chicken'],
  ['Broiler', 'livestock_broiler'],
];

// Enterprise: three carry a type plus separate product and machinery losses;
// two carry a single amount.
const ENTERPRISE_DETAILED = [
  ['Handloom', 'enterprise_handloom'],
  ['Food Processing', 'enterprise_food_processing'],
  ['Shop', 'enterprise_shop'],
];
const ENTERPRISE_SIMPLE = [
  ['AGEY Vehicle', 'enterprise_agey_vehicle'],
  ['Sakhi Express', 'enterprise_sakhi_express'],
];

// [label, taken-flag, outstanding, bank-name column or null]
const LOANS = [
  ['SHG Loan', 'shg_loan_individual', 'shg_loan_outstanding', null],
  ['Bank Loan', 'bank_loan_individual', 'bank_loan_outstanding', 'bank_name'],
  ['PMFME', 'pmfme_loan', 'pmfme_outstanding', 'pmfme_bank_name'],
  ['CEF', 'cef_loan', 'cef_outstanding', null],
  ['AGEY', 'agey_loan', 'agey_outstanding', null],
];

const SINGLES = [
  'agriculture_affected', 'area_affected_bigha',
  'livestock_total_loss_amount', 'livestock_loss_percent',
  'agriculture_fishery_affected', 'agriculture_fishery_pond_area_bigha',
  'agriculture_fishery_loss_amount', 'agriculture_fishery_loss_percent',
  'enterprise_affected', 'enterprise_total_loss_amount',
  'moratorium',
  'survey_date', 'mobile_number', 'surveyor_name', 'surveyor_contact',
  'designation', 'survey_status', 'validate', 'remarks', 'clf_code', 'vo_code',
];

/** Every surveys column this module reads. */
const SHOWN = [
  ...SINGLES,
  ...AGRI_PARTICULARS.flatMap(([, c]) => [`${c}_affected`, `${c}_loss_amount`, `${c}_loss_percent`]),
  ...LIVESTOCK_KINDS.flatMap(([, c]) => [`${c}_before_flood`, c, `${c}_loss_amount`]),
  ...ENTERPRISE_DETAILED.flatMap(([, c]) => [
    `${c}_affected`, `${c}_ep_type`, `${c}_product_loss_amount`, `${c}_machinery_loss_amount`,
  ]),
  ...ENTERPRISE_SIMPLE.flatMap(([, c]) => [`${c}_affected`, `${c}_loss_amount`]),
  ...LOANS.flatMap(([, flag, out, bank]) => (bank ? [flag, out, bank] : [flag, out])),
];

/**
 * Columns deliberately not part of the damage picture:
 * geography and identity (already shown in the member header), and internal
 * bookkeeping.
 */
const EXCLUDED = [
  // Superseded, not ignored: both fold fishery into an "agriculture" figure
  // (see the note in buildSurveyDetail), so this module computes the total and
  // the average from the four crop particulars instead. The columns still exist
  // and other reports may use them; they are simply not the right basis here.
  'agriculture_total_loss_amount', 'agriculture_avg_loss_percent',

  'survey_id', 'member_code', 'member_name', 'member_id',
  'district_id', 'district_name', 'block_id', 'block_name',
  'panchayat_id', 'panchayat_name', 'village_id', 'village_name',
  'shg_code', 'shg_name',
  'surveyed_by', 'verified_by', 'validationdate', 'created_at', 'updated_at',
];

/** `s.col AS sv_col` for every shown column, for splicing into a SELECT. */
const SELECT_FRAGMENT = SHOWN.map((c) => `s.\`${c}\` AS \`sv_${c}\``).join(',\n  ');

const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0);
const yes = (v) => num(v) === 1;

/**
 * Reshape a query row (carrying the sv_-prefixed columns) into the grouped
 * structure the Restoration form renders.
 *
 * Every group reports `affected` so the client can show the detail only when
 * there is something to show, and `rows` already formatted as
 * [label, value] pairs — the client stays a renderer and the wording lives in
 * one place.
 */
function buildSurveyDetail(r) {
  const g = (c) => r[`sv_${c}`];

  // Agriculture totals are computed from the four CROP particulars, not from
  // agriculture_total_loss_amount / agriculture_avg_loss_percent.
  //
  // Verified across every agriculture-affected survey: those two stored columns
  // fold the fishery figures in — the total is the four particulars plus
  // agriculture_fishery_loss_amount, and the average is the mean taken over
  // five particulars including fishery. Fishery has its own section here, so
  // using them would count it twice and leave a panel whose total and average
  // disagree with the rows listed above them. (A survey with fishery-only loss
  // stored a 74% "agriculture" average against no crop loss at all.)
  const agriItems = AGRI_PARTICULARS
    .map(([lbl, c]) => ({
      label: lbl,
      affected: yes(g(`${c}_affected`)),
      amount: num(g(`${c}_loss_amount`)),
      percent: num(g(`${c}_loss_percent`)),
    }))
    .filter((x) => x.affected || x.amount > 0);

  // Mean over the particulars that actually recorded a loss — the same
  // semantics the stored column uses, minus fishery.
  const pcts = AGRI_PARTICULARS
    .map(([, c]) => num(g(`${c}_loss_percent`)))
    .filter((v) => v > 0);

  const agriculture = {
    affected: yes(g('agriculture_affected')),
    area_bigha: num(g('area_affected_bigha')),
    total_amount: agriItems.reduce((a, x) => a + x.amount, 0),
    avg_percent: pcts.length ? pcts.reduce((a, v) => a + v, 0) / pcts.length : 0,
    items: agriItems,
  };

  const livestock = {
    total_amount: num(g('livestock_total_loss_amount')),
    loss_percent: num(g('livestock_loss_percent')),
    items: LIVESTOCK_KINDS
      .map(([lbl, c]) => ({
        label: lbl,
        before_flood: num(g(`${c}_before_flood`)),
        lost: num(g(c)),
        amount: num(g(`${c}_loss_amount`)),
      }))
      .filter((x) => x.before_flood > 0 || x.lost > 0 || x.amount > 0),
  };
  livestock.affected = livestock.items.length > 0;

  const fishery = {
    affected: yes(g('agriculture_fishery_affected')),
    pond_area_bigha: num(g('agriculture_fishery_pond_area_bigha')),
    loss_amount: num(g('agriculture_fishery_loss_amount')),
    loss_percent: num(g('agriculture_fishery_loss_percent')),
  };

  const enterprise = {
    affected: yes(g('enterprise_affected')),
    total_amount: num(g('enterprise_total_loss_amount')),
    items: [
      ...ENTERPRISE_DETAILED.map(([lbl, c]) => ({
        label: lbl,
        affected: yes(g(`${c}_affected`)),
        ep_type: g(`${c}_ep_type`) || '',
        product_amount: num(g(`${c}_product_loss_amount`)),
        machinery_amount: num(g(`${c}_machinery_loss_amount`)),
        amount: num(g(`${c}_product_loss_amount`)) + num(g(`${c}_machinery_loss_amount`)),
      })),
      ...ENTERPRISE_SIMPLE.map(([lbl, c]) => ({
        label: lbl,
        affected: yes(g(`${c}_affected`)),
        ep_type: '',
        product_amount: 0,
        machinery_amount: 0,
        amount: num(g(`${c}_loss_amount`)),
      })),
    ].filter((x) => x.affected || x.amount > 0),
  };

  const loans = LOANS
    .map(([lbl, flag, out, bank]) => ({
      label: lbl,
      taken: yes(g(flag)),
      outstanding: num(g(out)),
      bank: bank ? g(bank) || '' : '',
    }))
    .filter((x) => x.taken || x.outstanding > 0);

  // 1 = Yes, 2 = No, NULL = never asked.
  const mor = g('moratorium');
  const financial = {
    loans,
    total_outstanding: loans.reduce((a, x) => a + x.outstanding, 0),
    moratorium: mor === null || mor === undefined ? null : num(mor),
    moratorium_label: num(mor) === 1 ? 'Yes' : num(mor) === 2 ? 'No' : 'Not answered',
  };

  const meta = {
    survey_date: g('survey_date'),
    mobile_number: g('mobile_number'),
    surveyor_name: g('surveyor_name'),
    surveyor_contact: g('surveyor_contact'),
    designation: g('designation'),
    clf_code: g('clf_code'),
    vo_code: g('vo_code'),
    survey_status: num(g('survey_status')) === 1 ? 'Completed' : 'Under Process',
    validate_label: num(g('validate')) === 1 ? 'Approved'
      : num(g('validate')) === 2 ? 'Rejected'
        : num(g('validate')) === 3 ? 'Needs Correction' : 'Not reviewed',
    remarks: g('remarks') || '',
  };

  return { agriculture, livestock, fishery, enterprise, financial, meta };
}

module.exports = {
  SHOWN,
  EXCLUDED,
  SELECT_FRAGMENT,
  buildSurveyDetail,
  AGRI_PARTICULARS,
  LIVESTOCK_KINDS,
  LOANS,
};
