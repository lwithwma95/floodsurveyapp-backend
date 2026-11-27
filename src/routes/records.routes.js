"use strict";

const express = require("express");
const pool = require("../config/db");
const { verifyToken, scopeFilter } = require("../middleware/auth");
const { availableIndexes } = require("../config/memberIndexes");
const asyncHandler = require("../middleware/asyncHandler");

const router = express.Router();

// Server-side cache for the public report.
//
// This endpoint takes no parameters and returns the same payload to everyone,
// so there is nothing to vary on. Caching it matters more here than anywhere
// else in the app because the route is unauthenticated: without it, anyone
// refreshing /report repeatedly aims a multi-second aggregate over the 425k-row
// members table straight at the database, with no login to rate-limit against.
// One in-flight promise is shared as well, so a burst of simultaneous first
// requests produces a single query rather than one per caller.
//
// The refresh runs on a TIMER rather than on expiry. With lazy expiry the cache
// goes cold every 3 minutes and the next visitor to arrive pays the entire
// rebuild — measured at 23s. That visitor is picked at random, roughly twenty
// times an hour, and there is nothing they can do about it. Rebuilding in the
// background instead means the cached payload is replaced only once the new one
// is ready, so every request is served from memory in milliseconds.
//
// Stale-while-revalidating is deliberate: if a rebuild fails or runs long, the
// previous payload keeps being served (with its own generated_at, so the page
// still shows how old it is) rather than callers being made to wait.
const PUBLIC_REPORT_TTL_MS = 3 * 60 * 1000;
let publicReportCache = { payload: null, builtAt: 0 };
let publicReportInFlight = null;
let publicReportTimer = null;

/** Build once, sharing one in-flight promise across concurrent callers. */
function refreshPublicReport() {
  if (!publicReportInFlight) {
    publicReportInFlight = buildPublicReport()
      .then((payload) => {
        publicReportCache = { payload, builtAt: Date.now() };
        return payload;
      })
      .finally(() => {
        publicReportInFlight = null;
      });
  }
  return publicReportInFlight;
}

/**
 * Start the background refresh loop, once, on the first request.
 *
 * Not started at module load: that would fire a multi-second aggregate on every
 * process start — including short-lived ones like `npm run migrate` — even if
 * nobody ever opens /report.
 *
 * unref() keeps the timer from holding the event loop open, so the graceful
 * shutdown in server.js can still exit cleanly.
 */
function startPublicReportRefresh() {
  if (publicReportTimer) return;
  publicReportTimer = setInterval(() => {
    // A failed background rebuild must not become an unhandled rejection; the
    // previous payload simply stays in place until the next tick succeeds.
    refreshPublicReport().catch(() => {});
  }, PUBLIC_REPORT_TTL_MS);
  if (typeof publicReportTimer.unref === 'function') publicReportTimer.unref();
}

// Per-particular breakdown for the /report tabs (Agriculture / Enterprise /
// Livestock Affected, and Loss Average), district-wise.
//
// "Member No" is the number of MEMBERS reporting that particular, not a sum of
// quantities — hence COUNT(DISTINCT member_code) rather than SUM. Agriculture
// and enterprise have an explicit per-particular "affected" flag; livestock has
// none, so a member counts when their loss count for that animal is > 0.
//
// Enterprise amounts add the product and machinery components together, since
// the survey captures them separately but the report shows one figure.
//
// Averages are the mean loss AMOUNT among members who actually reported that
// kind of loss — NULLIF turns 0 into NULL so AVG skips members with no loss of
// that type instead of dragging the average down. Note the schema has percent
// columns for agriculture and livestock but none for enterprise, so an amount
// is the only basis all three can share.
//
// Scope is a COMPLETED survey belonging to a member still tagged
// flood_affected = 1 — deliberately the same population as the "Survey
// Completed" column above, so every figure on /report reconciles with every
// other and with the equivalent hand-written SQL.
//
// The trade-off: a completed survey whose member is later re-tagged (or reset
// to NULL) drops out of these tabs even though its recorded loss still exists
// in `surveys`. That is intended — consistency across the report was chosen
// over showing losses the report itself no longer counts as affected. If the
// tabs ever look empty while surveys clearly exist, check flood_affected on
// those members first; it is almost certainly a reset tag rather than a bug.
const AG_PARTS = [
  ['paddy', 'agriculture_paddy'],
  ['vegetables', 'agriculture_vegetables'],
  ['horticulture', 'agriculture_horticulture'],
  ['bee', 'agriculture_bee_keeping'],
  ['fishery', 'agriculture_fishery'],
];
const EP_PARTS = [
  ['handloom', 'enterprise_handloom', true],
  ['food_processing', 'enterprise_food_processing', true],
  ['shop', 'enterprise_shop', true],
  ['agey', 'enterprise_agey_vehicle', false],
  ['sakhi_express', 'enterprise_sakhi_express', false],
];
const LS_PARTS = [
  ['cow', 'livestock_cow'],
  ['pig', 'livestock_pig'],
  ['goat', 'livestock_goat'],
  ['poultry', 'livestock_backyard_chicken'],
  ['broiler', 'livestock_broiler'],
];

// The five outstanding-loan columns, in the order the survey form asks for
// them so the report reads the same way.
const LOAN_PARTS = [
  ['shg', 'shg_loan_outstanding'],
  ['bank', 'bank_loan_outstanding'],
  ['pmfme', 'pmfme_outstanding'],
  ['cef', 'cef_outstanding'],
  ['agey', 'agey_outstanding'],
];
const LOAN_SUM = LOAN_PARTS.map(([, c]) => `COALESCE(s.${c}, 0)`).join(' + ');

const PARTICULARS_FIELDS = [
  ...AG_PARTS.flatMap(([k, col]) => [
    `COUNT(DISTINCT CASE WHEN s.${col}_affected = 1 THEN m.member_code END) AS ag_${k}_members`,
    `COALESCE(SUM(s.${col}_loss_amount), 0) AS ag_${k}_amount`,
  ]),
  ...EP_PARTS.flatMap(([k, col, split]) => [
    `COUNT(DISTINCT CASE WHEN s.${col}_affected = 1 THEN m.member_code END) AS ep_${k}_members`,
    split
      ? `COALESCE(SUM(COALESCE(s.${col}_product_loss_amount, 0) + COALESCE(s.${col}_machinery_loss_amount, 0)), 0) AS ep_${k}_amount`
      : `COALESCE(SUM(s.${col}_loss_amount), 0) AS ep_${k}_amount`,
  ]),
  ...LS_PARTS.flatMap(([k, col]) => [
    `COUNT(DISTINCT CASE WHEN s.${col} > 0 THEN m.member_code END) AS ls_${k}_members`,
    `COALESCE(SUM(s.${col}_loss_amount), 0) AS ls_${k}_amount`,
  ]),
  // Per-category affected-member counts and amounts. "Affected" here means the
  // member actually recorded a loss of that kind (> 0), not merely that the
  // section was toggled on — a toggled section with no value would otherwise
  // inflate the member count while contributing nothing to the amount.
  //
  // These reconcile exactly with the average beside them: SUM over all rows
  // equals SUM over the > 0 rows (zeros add nothing), and the count is those
  // same rows, so amount / members == AVG(NULLIF(...)) by construction.
  `COUNT(DISTINCT CASE WHEN COALESCE(s.agriculture_total_loss_amount, 0) > 0 THEN m.member_code END) AS ag_total_members`,
  `COALESCE(SUM(s.agriculture_total_loss_amount), 0) AS ag_total_amount`,
  `COUNT(DISTINCT CASE WHEN COALESCE(s.enterprise_total_loss_amount, 0) > 0 THEN m.member_code END) AS ep_total_members`,
  `COALESCE(SUM(s.enterprise_total_loss_amount), 0) AS ep_total_amount`,
  `COUNT(DISTINCT CASE WHEN COALESCE(s.livestock_total_loss_amount, 0) > 0 THEN m.member_code END) AS ls_total_members`,
  `COALESCE(SUM(s.livestock_total_loss_amount), 0) AS ls_total_amount`,
  `COALESCE(AVG(NULLIF(s.agriculture_total_loss_amount, 0)), 0) AS avg_agriculture_loss`,
  `COALESCE(AVG(NULLIF(s.enterprise_total_loss_amount, 0)), 0)  AS avg_enterprise_loss`,
  `COALESCE(AVG(NULLIF(s.livestock_total_loss_amount, 0)), 0)   AS avg_livestock_loss`,
  // Loans Details tab. Per loan type: how many members carry one, and the
  // combined outstanding. Counted on > 0 rather than on the companion
  // "has this loan" flag, because an outstanding balance of zero is a repaid
  // loan and does not belong in an outstanding-loan total.
  ...LOAN_PARTS.flatMap(([k, col]) => [
    `COUNT(DISTINCT CASE WHEN COALESCE(s.${col}, 0) > 0 THEN m.member_code END) AS loan_${k}_members`,
    `COALESCE(SUM(s.${col}), 0) AS loan_${k}_amount`,
  ]),
  // Moratorium consent, from surveys.moratorium (1 = Yes, 2 = No, NULL = the
  // cadre has not answered).
  //
  // Scoped to members carrying a BANK loan, because that is who the moratorium
  // is offered to — counting "Not Answered" across everyone would sweep in
  // members who were never asked, and the number would read as a backlog that
  // does not exist. Scoped this way the three columns sum to the Bank Loan
  // Members column beside them.
  `COUNT(DISTINCT CASE WHEN COALESCE(s.bank_loan_outstanding, 0) > 0 AND s.moratorium = 1 THEN m.member_code END) AS moratorium_yes`,
  `COUNT(DISTINCT CASE WHEN COALESCE(s.bank_loan_outstanding, 0) > 0 AND s.moratorium = 2 THEN m.member_code END) AS moratorium_no`,
  `COUNT(DISTINCT CASE WHEN COALESCE(s.bank_loan_outstanding, 0) > 0 AND s.moratorium IS NULL THEN m.member_code END) AS moratorium_pending`,
  // Members carrying at least one of the five, so the tab's total row counts
  // people rather than loans — someone with three loans is still one member.
  `COUNT(DISTINCT CASE WHEN (${LOAN_SUM}) > 0 THEN m.member_code END) AS loan_any_members`,
  `COALESCE(SUM(${LOAN_SUM}), 0) AS loan_total_amount`,
  // Loss Average tab: members carrying ANY loss, and the combined amount. The
  // client divides one by the other for "Avg. Loss Amount", so the figure is
  // always consistent with the two columns shown beside it.
  `COUNT(DISTINCT CASE WHEN (COALESCE(s.agriculture_total_loss_amount, 0) +
                             COALESCE(s.enterprise_total_loss_amount, 0) +
                             COALESCE(s.livestock_total_loss_amount, 0)) > 0
                       THEN m.member_code END) AS loss_members`,
  `COALESCE(SUM(COALESCE(s.agriculture_total_loss_amount, 0) +
                COALESCE(s.enterprise_total_loss_amount, 0) +
                COALESCE(s.livestock_total_loss_amount, 0)), 0) AS total_loss_amount`,
];

const PARTICULARS_ALIASES = PARTICULARS_FIELDS.map((f) => f.split(' AS ')[1].trim());

// Read off the same `sc` derived table as survey_completed/affected_mmua — see
// completedSurveyJoin() for why those were merged.
const PARTICULARS_SELECT = PARTICULARS_ALIASES.map(
  (a) => `COALESCE(sc.${a}, 0) AS ${a}`
).join(',\n              ');

// Exactly the `surveys` columns the aggregates above read.
//
// LATEST_COMPLETED_SURVEY is a derived table, so MySQL materialises it in full
// before joining — `SELECT s1.*` drags all ~90 survey columns through that
// materialisation to use about 15 of them. Naming them cut the public report's
// survey pass from 6.64s to 4.33s.
//
// Derived from the same AG/EP/LS_PARTS the aggregates are built from, so adding
// a particular updates this list automatically instead of silently producing
// "Unknown column" at request time.
const PARTICULARS_SURVEY_COLUMNS = [
  'member_code',
  ...AG_PARTS.flatMap(([, col]) => [`${col}_affected`, `${col}_loss_amount`]),
  ...EP_PARTS.flatMap(([, col, split]) =>
    split
      ? [`${col}_affected`, `${col}_product_loss_amount`, `${col}_machinery_loss_amount`]
      : [`${col}_affected`, `${col}_loss_amount`]
  ),
  ...LS_PARTS.flatMap(([, col]) => [col, `${col}_loss_amount`]),
  'agriculture_total_loss_amount',
  'enterprise_total_loss_amount',
  'livestock_total_loss_amount',
  // Backs the Validation Completed column below. Named here because
  // latestCompletedSurvey() selects an explicit column list, so anything the
  // aggregates read has to be in it or the query fails with "Unknown column".
  'validate',
  'moratorium',
  ...LOAN_PARTS.map(([, col]) => col),
];

// The columns the "Highest Loss" table needs — a much shorter list than above.
const TOP_LOSS_SURVEY_COLUMNS = [
  'member_code', 'member_name', 'shg_name',
  'district_id', 'block_id', 'panchayat_id', 'village_id',
  'agriculture_total_loss_amount', 'enterprise_total_loss_amount', 'livestock_total_loss_amount',
];

/**
 * One completed survey per member — the newest — selecting only `columns`.
 *
 * `scope` is an optional predicate on `surveys`, applied inside the MAX() pass
 * so the derived table is BUILT small rather than built whole and filtered
 * afterwards. That distinction is the whole optimisation: MySQL materialises
 * this derived table before any outer WHERE can touch it, so scoping the outer
 * join alone barely helps (measured 6.1s -> 3.9s at GP level) while scoping the
 * MAX() pass collapses it (6.1s -> 0.4s).
 *
 * It is written against `surveys` unaliased, so callers pass plain column names
 * — 'block_id = ?', not 's1.block_id = ?'.
 */
function latestCompletedSurvey(columns, scope) {
  return `
    SELECT ${columns.map((c) => `s1.${c}`).join(', ')}
    FROM surveys s1
    INNER JOIN (
      SELECT member_code, MAX(survey_id) AS max_id
      FROM surveys WHERE survey_status = 1${scope ? ` AND ${scope}` : ''} GROUP BY member_code
    ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id`;
}

// Exactly the surveys columns the /records money aggregate reads. Same reason
// as PARTICULARS_SURVEY_COLUMNS: naming them keeps ~80 unread columns out of
// the materialised derived table.
const IMPACT_SURVEY_COLUMNS = [
  'member_code',
  'agriculture_total_loss_amount',
  'enterprise_total_loss_amount',
  'livestock_total_loss_amount',
  'shg_loan_outstanding',
  'bank_loan_outstanding',
  'pmfme_outstanding',
  'cef_outstanding',
  'agey_outstanding',
  // Feeds the Validation column. Must be listed here: this derived table names
  // its columns explicitly, so anything the aggregates reference but this list
  // omits fails at request time with "Unknown column".
  'validate',
];

/**
 * Everything the report needs from completed surveys, in ONE pass.
 *
 * This used to be two derived tables — `sc` (survey_completed, affected_mmua)
 * and `pt` (the ~40 per-particular aggregates). They had identical FROM, JOIN,
 * WHERE and GROUP BY and differed only in their SELECT list, so the database
 * built and scanned LATEST_COMPLETED_SURVEY twice to answer one page.
 *
 * Merged, and with the column list trimmed (PARTICULARS_SURVEY_COLUMNS):
 *     sc + pt separately ........ 6.23s + 5.83s = 12.06s
 *     merged, SELECT s1.* ....... 6.64s
 *     merged, named columns ..... 4.33s
 *
 * A function rather than a const because it reads PARTICULARS_SURVEY_COLUMNS
 * and is called at request time, when everything above is initialised.
 */
function completedSurveyJoin() {
  return `
       LEFT JOIN (
         SELECT m.district_id AS geo_id,
                COUNT(DISTINCT m.member_code) AS survey_completed,
                COUNT(DISTINCT CASE WHEN m.mmua_grant = 1 THEN m.member_code END) AS affected_mmua,
                -- Validation Completed: the Block Admin has reached a decision,
                -- Approved (1) or Rejected (2) alike — both are "validated", the
                -- column just records which way it went. NULL and 0 mean no
                -- decision yet and are not counted -- IN (1, 2) already yields
                -- NULL rather than true for a NULL validate, so no COALESCE is
                -- needed here. Counted on m.member_code, so a member holding
                -- more than one completed survey row still counts once.
                COUNT(DISTINCT CASE WHEN s.validate IN (1, 2) THEN m.member_code END) AS validation_completed,
                ${PARTICULARS_FIELDS.join(',\n                ')}
         FROM (${latestCompletedSurvey(PARTICULARS_SURVEY_COLUMNS)}) s
         JOIN members m ON m.member_code = s.member_code
         WHERE m.flood_affected = 1
         GROUP BY m.district_id
       ) sc ON sc.geo_id = d.district_id`;
}

/**
 * GET /api/records/public-report  — PUBLIC, no authentication.
 *
 * Backs the /report page: district-wise survey progress for flood-affected
 * districts (districts.flood_status = 1).
 *
 * Declared ABOVE router.use(verifyToken) on purpose — Express applies
 * middleware in definition order, so anything registered after that line is
 * protected and this deliberately is not. It also avoids having to mount a new
 * router in server.js, which carries the deployment's logging/shutdown setup.
 *
 * Deliberately narrow: it returns member counts only. The authenticated
 * /records aggregate also carries loss amounts and outstanding-loan totals, and
 * those have no business being readable without a login, so this uses its own
 * query rather than reusing impactQuery.
 */
router.get(
  '/public-report',
  asyncHandler(async (req, res) => {
    startPublicReportRefresh();
    // Serve whatever is cached, however old. The timer keeps it fresh; if a
    // rebuild is running or failed, a slightly stale page beats a 20s wait.
    if (publicReportCache.payload) return res.json(publicReportCache.payload);
    // Only the very first caller after a restart waits for a build.
    return res.json(await refreshPublicReport());
  })
);

async function buildPublicReport() {
  {
    const indexes = await availableIndexes();
    const hint = indexes.has('idx_members_district_flood')
      ? 'FORCE INDEX (idx_members_district_flood)'
      : '';

    const [districts] = await pool.query(
      `SELECT d.district_id AS id, d.district_name AS district,
              COALESCE(ms.total_members, 0)      AS total_members,
              COALESCE(ms.not_affected, 0)       AS not_affected,
              COALESCE(ms.affected, 0)           AS affected,
              COALESCE(ms.pending, 0)            AS pending,
              COALESCE(sc.survey_completed, 0)     AS survey_completed,
              COALESCE(sc.affected_mmua, 0)        AS affected_mmua,
              COALESCE(sc.validation_completed, 0) AS validation_completed,
              COALESCE(mg.not_affected_mmua, 0)  AS not_affected_mmua,
              GREATEST(COALESCE(ms.affected, 0) - COALESCE(sc.survey_completed, 0), 0) AS under_progress,
              ${PARTICULARS_SELECT}
       FROM districts d
       LEFT JOIN (
         SELECT m.district_id AS geo_id,
                COUNT(*) AS total_members,
                SUM(CASE WHEN m.flood_affected = 2 THEN 1 ELSE 0 END) AS not_affected,
                SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected,
                SUM(CASE WHEN m.flood_affected IS NULL OR m.flood_affected NOT IN (1, 2) THEN 1 ELSE 0 END) AS pending
         FROM members m ${hint}
         WHERE m.district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)
         GROUP BY m.district_id
       ) ms ON ms.geo_id = d.district_id
       -- Affected side, and the per-particular breakdown, in one pass.
       -- affected_mmua is deliberately counted here rather than from members
       -- alone: an Affected MMUA beneficiary only counts once the survey is
       -- COMPLETED (flood_affected = 1 AND mmua_grant = 1 AND survey_status = 1),
       -- and the completed-survey set is exactly what this join is.
       ${completedSurveyJoin()}
       -- Not-Affected side. No survey requirement: these members never reach the
       -- survey form, so flood_affected = 2 AND mmua_grant = 1 is the whole rule.
       --
       -- Deliberately NOT scoped to flood districts: measured 2.35s unscoped vs
       -- 2.86s with the filter, because every flood_affected = 2 member already
       -- sits in one, so the filter only adds work. (The same filter IS a large
       -- win on /records, where the population is different.)
       LEFT JOIN (
         SELECT m.district_id AS geo_id,
                SUM(CASE WHEN m.mmua_grant = 1 THEN 1 ELSE 0 END) AS not_affected_mmua
         FROM members m
         WHERE m.flood_affected = 2
         GROUP BY m.district_id
       ) mg ON mg.geo_id = d.district_id
       WHERE d.flood_status = 1
       ORDER BY d.district_name`
    );

    // Worst-hit individual members, for the "Highest Loss" table on /report.
    //
    // Always fetches the top 100. The page's dropdown (Top 10/25/50/100) slices
    // this client-side rather than refetching, so switching is instant and the
    // whole thing still rides the one 3-minute cache below.
    //
    // Two deliberate departures from a plain "SELECT ... FROM surveys":
    //
    // 1. district_name / block_name / panchayat_name / village_name are NOT
    //    columns on `surveys` — only shg_name and member_name are. They come
    //    from the master tables via the geo ids, hence the joins.
    //
    // 2. It reads from LATEST_COMPLETED_SURVEY, not from `surveys` directly.
    //    `surveys` has no unique key on member_code and 137 members currently
    //    hold more than one completed survey (one holds 27), so querying the
    //    raw table can list the same person several times. It happens not to
    //    today, but it is one high-loss resubmission away from doing so.
    const [topLosses] = await pool.query(
      `SELECT d.district_name, b.block_name, p.panchayat_name, v.village_name,
              s.shg_name, s.member_name,
              (IFNULL(s.agriculture_total_loss_amount, 0) +
               IFNULL(s.enterprise_total_loss_amount, 0) +
               IFNULL(s.livestock_total_loss_amount, 0)) AS total_loss
       FROM (${latestCompletedSurvey(TOP_LOSS_SURVEY_COLUMNS)}) s
       JOIN districts d ON d.district_id = s.district_id AND d.flood_status = 1
       LEFT JOIN blocks     b ON b.block_id     = s.block_id
       LEFT JOIN panchayats p ON p.panchayat_id = s.panchayat_id
       LEFT JOIN villages   v ON v.village_id   = s.village_id
       ORDER BY total_loss DESC
       LIMIT 100`
    );

    return { generated_at: new Date().toISOString(), districts, top_losses: topLosses };
  }
}

/**
 * GET /api/records/restoration-public-report  — PUBLIC, no authentication.
 *
 * Powers /restoration-report, the public restoration progress page and its map.
 * Declared ABOVE router.use(verifyToken) for the same reason /public-report is:
 * Express applies middleware in definition order, so anything after that line
 * is protected and this deliberately is not.
 *
 * COUNTS ONLY, no money — deliberately, and this is the important part.
 * ---------------------------------------------------------------------------
 * A restoration plan carries land reclamation and rabi input costs, shed repair
 * and restocking costs, pond repair, relief received, SHG savings, the
 * household's existing debt and its total estimated loss. None of that is
 * readable without a login today, and /public-report is narrow for exactly that
 * reason. Publishing an intended-cost or relief figure per district here would
 * quietly widen what an anonymous visitor can see about identifiable
 * households, so this returns how MANY households are at each stage and nothing
 * about the amounts. The authenticated /restoration-plans screen and its export
 * remain the place for money.
 *
 * Priority needs are counts of households, so they are safe and included: they
 * say what kind of help is wanted without saying what it is worth.
 *
 * Cached on the same background-refresh pattern as /public-report — see the
 * long note at the top of this file for why the refresh is on a timer rather
 * than on expiry. Its own cache rather than a shared one: the two payloads have
 * different shapes and different build costs, and folding them together would
 * make every /report visitor pay for the restoration aggregate as well.
 */
const RESTORATION_REPORT_TTL_MS = 3 * 60 * 1000;
let restorationReportCache = { payload: null, builtAt: 0 };
let restorationReportInFlight = null;
let restorationReportTimer = null;

function refreshRestorationReport() {
  if (!restorationReportInFlight) {
    restorationReportInFlight = buildRestorationReport()
      .then((payload) => {
        restorationReportCache = { payload, builtAt: Date.now() };
        return payload;
      })
      .finally(() => {
        restorationReportInFlight = null;
      });
  }
  return restorationReportInFlight;
}

function startRestorationReportRefresh() {
  if (restorationReportTimer) return;
  restorationReportTimer = setInterval(() => {
    refreshRestorationReport().catch(() => {});
  }, RESTORATION_REPORT_TTL_MS);
  if (typeof restorationReportTimer.unref === 'function') restorationReportTimer.unref();
}

router.get(
  '/restoration-public-report',
  asyncHandler(async (req, res) => {
    startRestorationReportRefresh();
    if (restorationReportCache.payload) return res.json(restorationReportCache.payload);
    return res.json(await refreshRestorationReport());
  })
);

async function buildRestorationReport() {
  const indexes = await availableIndexes();
  const hint = indexes.has('idx_members_district_flood')
    ? 'FORCE INDEX (idx_members_district_flood)'
    : '';
  const blockHint = indexes.has('idx_members_block_flood')
    ? 'FORCE INDEX (idx_members_block_flood)'
    : '';

  // The funnel, district by district:
  //   affected         flood_affected = 1
  //   survey_approved  of those, whose latest survey is approved — ELIGIBLE
  //   planned          of those, who have a restoration plan
  //
  // Same definition of "eligible" the cadre form and the admin screen use, so
  // the three never disagree about who is countable.
  //
  // The latest survey per member is picked explicitly: `surveys` has no unique
  // key on member_code, and a member holding two rows would otherwise be
  // counted twice.
  const [districts] = await pool.query(
    `SELECT d.district_id AS id, d.district_name AS district,
            COALESCE(ms.total_members, 0)   AS total_members,
            COALESCE(ms.affected, 0)        AS affected,
            COALESCE(sa.survey_approved, 0) AS survey_approved,
            COALESCE(rs.planned, 0)         AS planned
     FROM districts d
     LEFT JOIN (
       SELECT m.district_id AS geo_id,
              COUNT(*) AS total_members,
              SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected
       FROM members m ${hint}
       WHERE m.district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)
       GROUP BY m.district_id
     ) ms ON ms.geo_id = d.district_id
     LEFT JOIN (
       SELECT m.district_id AS geo_id,
              COUNT(DISTINCT CASE WHEN s.validate = 1 THEN m.member_code END) AS survey_approved
       FROM (
         SELECT s1.member_code, s1.validate
         FROM surveys s1
         INNER JOIN (
           SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
         ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id
       ) s
       JOIN members m ON m.member_code = s.member_code
       WHERE m.flood_affected = 1
         AND m.district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)
       GROUP BY m.district_id
     ) sa ON sa.geo_id = d.district_id
     -- Driven by the restorations table (one row per planned household,
     -- hundreds of them) rather than by members, so this is a small scan plus
     -- a primary-key lookup rather than a pass over the whole roster.
     -- No backticks in here: this comment sits inside a JS template literal,
     -- and a backtick would end the string.
     LEFT JOIN (
       SELECT r.district_id AS geo_id, COUNT(*) AS planned
       FROM restorations r
       GROUP BY r.district_id
     ) rs ON rs.geo_id = d.district_id
     WHERE d.flood_status = 1
     ORDER BY d.district_name`
  );

  // The same funnel one level down, for the block map. Scoped to the flood
  // districts, so it stays the same population the district rows describe and
  // the two always add up.
  const [blocks] = await pool.query(
    `SELECT b.block_id AS id, b.block_name AS block,
            d.district_id AS district_id, d.district_name AS district,
            COALESCE(ms.total_members, 0)   AS total_members,
            COALESCE(ms.affected, 0)        AS affected,
            COALESCE(sa.survey_approved, 0) AS survey_approved,
            COALESCE(rs.planned, 0)         AS planned
     FROM blocks b
     JOIN districts d ON d.district_id = b.district_id AND d.flood_status = 1
     LEFT JOIN (
       SELECT m.block_id AS geo_id,
              COUNT(*) AS total_members,
              SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected
       FROM members m ${blockHint}
       WHERE m.block_id IN (
         SELECT block_id FROM blocks WHERE district_id IN
           (SELECT district_id FROM districts WHERE flood_status = 1))
       GROUP BY m.block_id
     ) ms ON ms.geo_id = b.block_id
     LEFT JOIN (
       SELECT m.block_id AS geo_id,
              COUNT(DISTINCT CASE WHEN s.validate = 1 THEN m.member_code END) AS survey_approved
       FROM (
         SELECT s1.member_code, s1.validate
         FROM surveys s1
         INNER JOIN (
           SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
         ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id
       ) s
       JOIN members m ON m.member_code = s.member_code
       WHERE m.flood_affected = 1
         AND m.block_id IN (
           SELECT block_id FROM blocks WHERE district_id IN
             (SELECT district_id FROM districts WHERE flood_status = 1))
       GROUP BY m.block_id
     ) sa ON sa.geo_id = b.block_id
     LEFT JOIN (
       SELECT r.block_id AS geo_id, COUNT(*) AS planned
       FROM restorations r
       GROUP BY r.block_id
     ) rs ON rs.geo_id = b.block_id
     ORDER BY d.district_name, b.block_name`
  );

  // Priority Need — what kind of help the plans ask for — was retired from
  // the form and is gone from the restorations table entirely (migration
  // 035), so there is nothing left to break down here any more.

  return {
    generated_at: new Date().toISOString(),
    districts,
    blocks,
  };
}

router.use(verifyToken);

const LIVESTOCK_AGG = `
  COALESCE(SUM(
    COALESCE(s.livestock_cow, 0) + COALESCE(s.livestock_pig, 0) + COALESCE(s.livestock_goat, 0) +
    COALESCE(s.livestock_backyard_chicken, 0) + COALESCE(s.livestock_broiler, 0)
  ), 0) AS total_livestock,
  COALESCE(SUM(
    COALESCE(s.livestock_cow, 0) + COALESCE(s.livestock_pig, 0) + COALESCE(s.livestock_goat, 0) +
    COALESCE(s.livestock_backyard_chicken, 0) + COALESCE(s.livestock_broiler, 0)
  ), 0) AS total_livestock_missing
`;

// Member-affected / survey-completion counts, pre-aggregated per geography
// level in a derived table before joining. Joining `members` directly
// alongside the existing `surveys` join (used for LIVESTOCK_AGG/count above)
// would cross-multiply both tables' rows per entity and corrupt every other
// aggregate, so this stays a separate one-row-per-entity derived table —
// "surveyed" means a *completed* survey (survey_status = 1), matching the
// Survey Completed / Not Survey Yet split used everywhere else in the app.
//
// members has ~3.8M rows. Filtering flood_affected = 1 in the derived table's
// WHERE clause (there's a plain index on that column) instead of inside a
// CASE/COUNT(DISTINCT ...) expression is what makes this fast — a CASE-based
// version that let MySQL scan every row (whether additionally scoped by
// scopeCol or not) took 20s+ to 2+ minutes; filtering on the index first
// brings the unscoped (state-wide) case down to ~0.1s. scopeCol being
// non-null adds a second, narrower WHERE clause matching the outer query's
// own scope (e.g. "block_id = ?" when listing GPs within one block).
function memberStatsJoin(memberGroupCol, entityAlias, entityCol, scopeCol) {
  const where = ["flood_affected = 1"];
  if (scopeCol) where.push(`${scopeCol} = ?`);
  return `
    LEFT JOIN (
      SELECT ${memberGroupCol} AS grp_id,
             COUNT(DISTINCT member_code) AS total_affected,
             COUNT(DISTINCT CASE WHEN member_code IN (
               SELECT member_code FROM surveys WHERE survey_status = 1
             ) THEN member_code END) AS total_surveyed
      FROM members
      WHERE ${where.join(" AND ")}
      GROUP BY ${memberGroupCol}
    ) ms ON ms.grp_id = ${entityAlias}.${entityCol}
  `;
}

const MEMBER_STATS_SELECT = `COALESCE(MAX(ms.total_affected), 0) AS total_affected, COALESCE(MAX(ms.total_surveyed), 0) AS total_surveyed`;

// The whole-table LATEST_COMPLETED_SURVEY constant that used to live here is
// gone: impactQuery now builds the same thing through latestCompletedSurvey(),
// scoped to the level and selecting only the columns it reads. The de-duplication
// it existed for is unchanged — `surveys` has no unique constraint on
// member_code, so a member with two completed rows would otherwise be counted
// twice and have their loss amounts double-summed.

// availableIndexes now lives in config/memberIndexes.js — dashboard.routes.js
// needs the same guard, and keeping one copy stops the two drifting apart.

/**
 * Flood-impact aggregate for the district / block / GP levels.
 *
 * Member counts and survey money are aggregated in two separate derived tables
 * rather than one joined pass. Joining `members` to `surveys` directly (as the
 * original hand-written query did) multiplies rows before grouping, and forces
 * MySQL to read every matching member row.
 *
 * `indexHint` is the caller-resolved FORCE INDEX clause (see availableIndexes
 * above) — empty when that index is not present yet. It matters because
 * `SUM(CASE WHEN flood_affected ...)` needs flood_affected alongside the
 * geography column; the plain single-column indexes cover only the latter, so
 * the optimizer resolves the geography from the index and then does one random
 * row fetch per member — ~500k of them for the five flood districts, measured
 * at 53s. The covering indexes from migration 016 answer it from the index
 * alone (~2.1s), but the optimizer still prefers the older narrower index
 * unless told otherwise (confirmed with EXPLAIN).
 *
 * `affected_survey_not_completed` is derived as affected − completed rather
 * than counted separately: the survey side is filtered to completed surveys,
 * so "affected with no completed survey" is exactly the remainder, and
 * deriving it avoids a second pass over members.
 *
 * The MMUA counts live in their own derived table (`mg`), NOT alongside the
 * other member counts in `ms`. That is deliberate and load bearing: the
 * covering index is (geography, flood_affected), so referencing mmua_grant in
 * `ms` makes it non-covering and MySQL falls back to one row fetch per member
 * — measured at 14.3s for the district listing versus 2.1s. `mg` instead
 * filters on flood_affected IN (1,2), which the plain flood_affected index
 * answers in milliseconds because only a handful of members are ever tagged.
 *
 * That relies on mmua_grant never being set without a flood tag, which holds
 * because both are written together (the Not-Affected dialog sets both; the
 * survey's Loans step only reaches members already tagged Affected; Reset
 * clears both). If MMUA ever becomes answerable on its own, this join has to
 * change — filtering on mmua_grant directly would need its own index.
 *
 * SCOPING
 * -------
 * All three derived tables are restricted to the level being displayed. They
 * were not always: `mg` and `ss` used to aggregate the whole state and were
 * then joined away, so listing six GPs still scanned 429k members and
 * materialised 113k surveys. Measured per level, old -> new:
 *
 *     district (State landing) .... 5.84s -> 5.30s
 *     block    (District landing) . 5.76s -> 0.93s
 *     GP       (Block landing) .... 6.13s -> 0.38s
 *     village ..................... 6.35s -> 0.06s
 *     SHG ......................... 6.12s -> 0.02s
 *
 * Figures are identical at every level; only the work is different. The state
 * landing barely moves because "all flood districts" is the whole dataset —
 * there is nothing to narrow to, and only the trimmed column list helps.
 *
 * `surveyWhere` filters on the surveys table's OWN denormalised geography
 * rather than going through members. That is exact here because member
 * geography is import-only: nothing in the application writes
 * members.district_id/block_id/panchayat_id/village_id/shg_code (the only
 * UPDATEs to `members` set flood_affected and mmua_grant), and the survey
 * snapshot is taken from the member's record. Verified across all 113,348
 * completed surveys — zero disagreements on any of the five columns. If member
 * remapping is ever added, surveys rows must be remapped with it or these
 * totals will silently drop the moved members.
 *
 * PARAMETER ORDER — the query takes its placeholders in this sequence:
 *   1. memberWhere  (ms, the member counts)
 *   2. memberWhere  (mg, the MMUA counts)
 *   3. surveyWhere  (ss, inside the MAX() pass)
 *   4. memberWhere  (ss, the outer member join)
 *   5. entityWhere  (the outer list of entities)
 * Every call site below happens to scope on a single id, so each passes that
 * same value five times.
 */
function impactQuery({
  table,
  alias,
  idCol,
  nameCol,
  memberGeoCol,
  indexHint,
  memberWhere,
  // Predicate on `surveys` for this level, using its own denormalised
  // district_id/block_id/panchayat_id/village_id. See the parameter-order note
  // in the doc comment above.
  surveyWhere,
  entityWhere,
  // Optional. The village level needs these because members.village_id is NULL
  // for a large share of rows (the SHG is the reliable source), so it groups on
  // COALESCE(m.village_id, msh.village_id) with the SHG joined in. Everything
  // else groups on its own column and needs no join.
  geoExpr,
  geoJoin = '',
}) {
  const geo = geoExpr || `m.${memberGeoCol}`;
  return `
    SELECT ${alias}.${idCol} AS id, ${alias}.${nameCol} AS label,
           COALESCE(ms.total_members, 0)               AS total_members,
           COALESCE(ms.not_affected_members, 0)        AS not_affected_members,
           COALESCE(ms.affected_members, 0)            AS affected_members,
           COALESCE(ss.affected_survey_completed, 0)   AS affected_survey_completed,
           GREATEST(COALESCE(ms.affected_members, 0) - COALESCE(ss.affected_survey_completed, 0), 0)
                                                       AS affected_survey_not_completed,
           COALESCE(ms.pending_survey, 0)              AS pending_survey,
           COALESCE(ss.agriculture_total_loss, 0)      AS agriculture_total_loss,
           COALESCE(ss.enterprise_total_loss, 0)       AS enterprise_total_loss,
           COALESCE(ss.livestock_total_loss, 0)        AS livestock_total_loss,
           COALESCE(ss.total_outstanding_loan, 0)      AS total_outstanding_loan,
           COALESCE(mg.not_received_mmua_grant, 0)     AS not_received_mmua_grant,
           COALESCE(mg.received_mmua_grant, 0)         AS received_mmua_grant,
           COALESCE(ss.validated_count, 0)             AS validated_count
    FROM ${table} ${alias}
    LEFT JOIN (
      SELECT ${geo} AS geo_id,
             COUNT(*) AS total_members,
             SUM(CASE WHEN m.flood_affected = 2 THEN 1 ELSE 0 END) AS not_affected_members,
             SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected_members,
             SUM(CASE WHEN m.flood_affected IS NULL OR m.flood_affected NOT IN (1, 2) THEN 1 ELSE 0 END) AS pending_survey
      FROM members m ${indexHint}
      ${geoJoin}
      WHERE ${memberWhere}
      GROUP BY ${geo}
    ) ms ON ms.geo_id = ${alias}.${idCol}
    LEFT JOIN (
      SELECT ${geo} AS geo_id,
             SUM(CASE WHEN m.mmua_grant = 1 THEN 1 ELSE 0 END) AS received_mmua_grant,
             SUM(CASE WHEN m.mmua_grant = 2 THEN 1 ELSE 0 END) AS not_received_mmua_grant
      FROM members m
      ${geoJoin}
      WHERE m.flood_affected IN (1, 2) AND ${memberWhere}
      GROUP BY ${geo}
    ) mg ON mg.geo_id = ${alias}.${idCol}
    LEFT JOIN (
      SELECT ${geo} AS geo_id,
             COUNT(DISTINCT CASE WHEN m.flood_affected = 1 THEN m.member_code END) AS affected_survey_completed,
             -- Surveys an admin has given a final verdict on: 1 = Approved,
             -- 2 = Rejected. 3 ("Need Correction by Admin") is deliberately
             -- excluded — it is sent back to the cadre rather than settled, so
             -- counting it here would overstate how much review is finished.
             -- NULL means nobody has looked at it yet.
             COUNT(DISTINCT CASE WHEN s.validate IN (1, 2) THEN m.member_code END) AS validated_count,
             SUM(s.agriculture_total_loss_amount) AS agriculture_total_loss,
             SUM(s.enterprise_total_loss_amount)  AS enterprise_total_loss,
             SUM(s.livestock_total_loss_amount)   AS livestock_total_loss,
             SUM(COALESCE(s.shg_loan_outstanding, 0) + COALESCE(s.bank_loan_outstanding, 0) +
                 COALESCE(s.pmfme_outstanding, 0)  + COALESCE(s.cef_outstanding, 0) +
                 COALESCE(s.agey_outstanding, 0))  AS total_outstanding_loan
      FROM (${latestCompletedSurvey(IMPACT_SURVEY_COLUMNS, surveyWhere)}) s
      JOIN members m ON m.member_code = s.member_code
      ${geoJoin}
      WHERE ${memberWhere}
      GROUP BY ${geo}
    ) ss ON ss.geo_id = ${alias}.${idCol}
    WHERE ${entityWhere}
    ORDER BY ${alias}.${nameCol}
  `;
}

// Per-member "latest survey" derived table — a member can have more than one
// surveys row (draft/resubmission), so a plain LEFT JOIN surveys would both
// multiply rows and pick an arbitrary one. This picks the highest survey_id
// per member, mirroring the ORDER BY survey_id DESC LIMIT 1 pattern used for
// the single-member detail lookup below, but for many members at once.
const LATEST_SURVEY_JOIN = `
  LEFT JOIN (
    SELECT s1.member_code, s1.survey_status
    FROM surveys s1
    INNER JOIN (
      SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
    ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id
  ) ls ON ls.member_code = m.member_code
`;

// Every survey column the full-details export carries, in the order the
// spreadsheet shows them. Listed explicitly rather than `s.*` so the export's
// shape is stable: adding a column to `surveys` later won't silently shift the
// spreadsheet's columns for whoever is already consuming it.
const FULL_EXPORT_SURVEY_COLUMNS = [
  "survey_date",
  "shg_code",
  "shg_name",
  "surveyor_name",
  "surveyor_contact",
  "agriculture_affected",
  "area_affected_bigha",
  "agriculture_paddy_affected",
  "agriculture_paddy_loss_amount",
  "agriculture_paddy_loss_percent",
  "agriculture_vegetables_affected",
  "agriculture_vegetables_loss_amount",
  "agriculture_vegetables_loss_percent",
  "agriculture_horticulture_affected",
  "agriculture_horticulture_loss_amount",
  "agriculture_horticulture_loss_percent",
  "agriculture_bee_keeping_affected",
  "agriculture_bee_keeping_loss_amount",
  "agriculture_bee_keeping_loss_percent",
  "agriculture_fishery_affected",
  "agriculture_fishery_pond_area_bigha",
  "agriculture_fishery_loss_amount",
  "agriculture_fishery_loss_percent",
  "agriculture_total_loss_amount",
  "agriculture_avg_loss_percent",
  "enterprise_affected",
  "enterprise_handloom_affected",
  "enterprise_handloom_ep_type",
  "enterprise_handloom_product_loss_amount",
  "enterprise_handloom_machinery_loss_amount",
  "enterprise_food_processing_affected",
  "enterprise_food_processing_ep_type",
  "enterprise_food_processing_product_loss_amount",
  "enterprise_food_processing_machinery_loss_amount",
  "enterprise_shop_affected",
  "enterprise_shop_ep_type",
  "enterprise_shop_product_loss_amount",
  "enterprise_shop_machinery_loss_amount",
  "enterprise_agey_vehicle_affected",
  "enterprise_agey_vehicle_loss_amount",
  "enterprise_sakhi_express_affected",
  "enterprise_sakhi_express_loss_amount",
  "enterprise_total_loss_amount",
  "livestock_cow_before_flood",
  "livestock_cow",
  "livestock_cow_loss_amount",
  "livestock_pig_before_flood",
  "livestock_pig",
  "livestock_pig_loss_amount",
  "livestock_goat_before_flood",
  "livestock_goat",
  "livestock_goat_loss_amount",
  "livestock_backyard_chicken_before_flood",
  "livestock_backyard_chicken",
  "livestock_backyard_chicken_loss_amount",
  "livestock_broiler_before_flood",
  "livestock_broiler",
  "livestock_broiler_loss_amount",
  "livestock_total_loss_amount",
  "livestock_loss_percent",
  "shg_loan_individual",
  "shg_loan_outstanding",
  "bank_loan_individual",
  "bank_name",
  "bank_loan_outstanding",
  "pmfme_loan",
  "pmfme_outstanding",
  "pmfme_bank_name",
  "cef_loan",
  "cef_outstanding",
  "agey_loan",
  "agey_outstanding",
  // NOTE: mmua_grant is deliberately NOT in this list. Every entry here is
  // prefixed with `s.` (the surveys table), but mmua_grant is a column on
  // `members` — including it produced "Unknown column 's.mmua_grant'" and a 500
  // on this endpoint. It is selected as m.mmua_grant in the query below.
  "survey_status",
  // Admin verification of the submitted survey.
  //   1 = Approved, 2 = Rejected, 3 = Need Correction by Admin
  // NULL means nobody has reviewed it yet — currently every row, since the
  // column is unpopulated. Exported as the raw number here and turned into the
  // wording above by the client, alongside the other coded columns.
  "validate",
  "remarks",
  // The cadre's loan-moratorium decision (1 = Yes, 2 = No, NULL = not asked),
  // written by /api/moratorium. Exported as the raw number; the client turns it
  // into wording alongside the other coded columns.
  "moratorium",
];

// No row cap. There used to be a FULL_EXPORT_MAX_ROWS constant described as a
// "hard ceiling", but it was never applied as a LIMIT — it only fed a
// `truncated` flag in the response, which therefore could never be true. The
// export has always returned every matching row; the constant just made it look
// otherwise. Removed rather than turned into a real limit, since a partial
// spreadsheet that silently disagrees with the on-screen counts is worse than a
// large one.

/**
 * GET /api/records/full-export
 *
 * One row per flood-affected member with their survey, for the "Download Full
 * Details" button on /records. Scope follows the caller's role, exactly like
 * the on-screen table: State Admin gets every district with flood_status = 1,
 * District Admin their own district, Block Admin their own block.
 *
 * LEFT JOIN, not INNER: an affected member who has not been surveyed yet still
 * appears, with the survey columns blank and survey_status empty. Dropping them
 * would make the spreadsheet quietly disagree with the "Affected Members" count
 * shown on the same screen.
 *
 * The survey side is de-duplicated to the newest completed-or-not row per
 * member, since `surveys` has no unique constraint on member_code and a member
 * with two rows would otherwise appear twice.
 *
 * Bank columns come from two places on purpose — see the join comment below.
 */
router.get(
  "/full-export",
  asyncHandler(async (req, res) => {
    const role = req.user.role;
    const params = [];
    let memberWhere;
    if (role === "district_admin") {
      memberWhere = "m.flood_affected = 1 AND m.district_id = ?";
      params.push(req.user.district_id);
    } else if (role === "block_admin" || role === "cadre") {
      memberWhere = "m.flood_affected = 1 AND m.block_id = ?";
      params.push(req.user.block_id);
    } else {
      memberWhere =
        "m.flood_affected = 1 AND m.district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)";
    }

    const surveyCols = FULL_EXPORT_SURVEY_COLUMNS.map((c) => `s.${c}`).join(
      ",\n              ",
    );

    const [rows] = await pool.query(
      // village_id / panchayat_id fall back to the member's SHG — a large share
      // of members have them NULL in the source data while the SHG has them,
      // and an SHG sits in exactly one village. Without this the Village column
      // exported blank for those members.
      `SELECT d.district_name, b.block_name, p.panchayat_name, v.village_name,
              m.member_name, m.member_code, m.relation_name AS guardian_name, m.mmua_grant,
              m.phone_no, sh.shg_name AS member_shg_name,
              COALESCE(NULLIF(bd.bank_name, '-'), m.bank_name) AS member_bank_name,
              NULLIF(bd.branch, '-') AS member_branch,
              NULLIF(bd.ifsc,   '-') AS member_ifsc,
              m.account_no AS member_account_no,
              ${surveyCols}
       FROM members m
       LEFT JOIN shg        sh ON sh.shg_code    = m.shg_code
       LEFT JOIN districts  d  ON d.district_id  = m.district_id
       LEFT JOIN blocks     b  ON b.block_id     = m.block_id
       LEFT JOIN panchayats p  ON p.panchayat_id = COALESCE(m.panchayat_id, sh.panchayat_id)
       LEFT JOIN villages   v  ON v.village_id   = COALESCE(m.village_id, sh.village_id)
       -- Bank / branch / IFSC come from bank_details, but account_no comes from
       -- members: bank_details.account_no is masked at source
       -- ("XXXXXXXXX8202") and is useless in a spreadsheet, while members holds
       -- the real, unmasked number.
       --
       -- LEFT JOIN for the same reason as the survey join above. Today every
       -- affected member inside a flood_status = 1 district happens to have a
       -- bank_details row, so INNER would currently return the same 12,395
       -- rows — but 123 affected members elsewhere have no bank_details row
       -- (121 of them do have an account_no in members). The moment another
       -- district's flood_status is switched on, INNER would start silently
       -- dropping members and the export would disagree with the "Affected
       -- Members" count on screen. Same reason bank_name falls back to
       -- m.bank_name rather than showing blank for an unmatched member.
       --
       -- This cannot fan out rows: bank_details holds exactly one row per
       -- member_code. NULLIF strips the source's '-' placeholder so missing
       -- values export blank, matching how every other empty column renders.
       --
       -- Aliased member_* because surveys already has its own bank_name: that
       -- one is the bank behind the member's individual *loan* (exported next
       -- to Bank Loan Outstanding), which is unrelated to the account they are
       -- paid into. Without the alias the survey column, selected after these,
       -- would silently overwrite this one in the row object.
       LEFT JOIN bank_details bd ON bd.member_code = m.member_code
       LEFT JOIN (
         SELECT s1.* FROM surveys s1
         INNER JOIN (
           SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
         ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id
       ) s ON s.member_code = m.member_code
       WHERE ${memberWhere}
       ORDER BY d.district_name, b.block_name, p.panchayat_name, v.village_name, m.member_name`,
      params,
    );

    res.json({ total: rows.length, rows });
  }),
);

/**
 * GET /api/records/pending-members?page=&page_size=
 *
 * Flat, paginated list of flood_affected members (scoped to the caller's own
 * district/block via scopeFilter, same as everything else cadre-facing) whose
 * latest survey isn't yet completed (no survey row, or survey_status <> 1).
 * This is what the cadre's "Pending Survey Members" tab on /my-surveys uses
 * instead of the old GP->Village->SHG stats drilldown — one flat list they
 * can page through, GP/Village/SHG shown as plain columns for context rather
 * than as a navigation hierarchy. flood_affected = 1 is filtered via a plain
 * WHERE (indexed) rather than inside a CASE, same reasoning as
 * memberStatsJoin above — this still touches the ~3.8M-row members table.
 */
router.get(
  "/pending-members",
  asyncHandler(async (req, res) => {
    const scope = scopeFilter(req.user, {
      districtCol: "m.district_id",
      blockCol: "m.block_id",
    });
    const limit = Math.min(Number(req.query.page_size) || 15, 100);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const offset = (page - 1) * limit;

    const where = `m.flood_affected = 1 AND ${scope.clause} AND (ls.survey_status IS NULL OR ls.survey_status <> 1)`;

    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM members m ${LATEST_SURVEY_JOIN} WHERE ${where}`,
      scope.params,
    );
    const [rows] = await pool.query(
      `SELECT m.member_code, m.member_name, m.phone_no, m.shg_code, sh.shg_name,
              m.panchayat_id, p.panchayat_name, m.village_id, v.village_name,
              ls.survey_status
       FROM members m
       ${LATEST_SURVEY_JOIN}
       LEFT JOIN shg sh ON sh.shg_code = m.shg_code
       LEFT JOIN panchayats p ON p.panchayat_id = COALESCE(m.panchayat_id, sh.panchayat_id)
       LEFT JOIN villages v ON v.village_id = COALESCE(m.village_id, sh.village_id)
       WHERE ${where}
       ORDER BY m.member_name
       LIMIT ? OFFSET ?`,
      [...scope.params, limit, offset],
    );
    res.json({ total, page, page_size: limit, rows });
  }),
);

/**
 * GET /api/records/browse?district_id=&block_id=&panchayat_id=&village_id=&shg_code=&member_code=&affected_only=
 *
 * Unlike /api/dashboard/drilldown (which only lists entities that already have
 * survey data), this always lists every district/block/GP/village/SHG/member —
 * survey counts show 0 where there are none. Every level down through SHG carries
 * the same livestock aggregate columns (not just district), plus member-affected/
 * surveyed stats (total_affected, total_surveyed — the client derives "not
 * surveyed yet" and percentage from those two). RBAC forces each role's own
 * scope onto the corresponding id regardless of what was requested — cadre is
 * scoped like block_admin (their own district/block), since they browse this
 * to find which of their own SHGs still have unsurveyed affected members.
 * Returns a server-resolved `breadcrumb` (so a direct URL / page refresh can
 * render the full trail without extra round-trips) plus either `rows` (the
 * next level down) or, once `member_code` is reached, a `detail` object with
 * that member's survey. `affected_only=1` restricts the member-level list to
 * flood_affected members only (used by the cadre's "who's left to survey"
 * drilldown; admin's /records browses everyone by default).
 */
router.get(
  "/browse",
  asyncHandler(async (req, res) => {
    const role = req.user.role;
    let {
      district_id,
      block_id,
      panchayat_id,
      village_id,
      shg_code,
      member_code,
    } = req.query;
    const affectedOnly = req.query.affected_only === "1";

    if (role === "district_admin") district_id = req.user.district_id;
    if (role === "block_admin" || role === "cadre") {
      district_id = req.user.district_id;
      block_id = req.user.block_id;
    }

    const breadcrumb = [];

    if (district_id) {
      const [[d]] = await pool.query(
        "SELECT district_name FROM districts WHERE district_id = ?",
        [district_id],
      );
      breadcrumb.push({
        level: "district",
        id: district_id,
        label: d ? d.district_name : district_id,
      });
    }
    if (block_id) {
      const [[b]] = await pool.query(
        "SELECT block_name FROM blocks WHERE block_id = ?",
        [block_id],
      );
      breadcrumb.push({
        level: "block",
        id: block_id,
        label: b ? b.block_name : block_id,
      });
    }
    if (panchayat_id) {
      const [[p]] = await pool.query(
        "SELECT panchayat_name FROM panchayats WHERE panchayat_id = ?",
        [panchayat_id],
      );
      breadcrumb.push({
        level: "gp",
        id: panchayat_id,
        label: p ? p.panchayat_name : panchayat_id,
      });
    }
    if (village_id) {
      const [[v]] = await pool.query(
        "SELECT village_name FROM villages WHERE village_id = ?",
        [village_id],
      );
      breadcrumb.push({
        level: "village",
        id: village_id,
        label: v ? v.village_name : village_id,
      });
    }
    if (shg_code) {
      const [[s]] = await pool.query(
        "SELECT shg_name FROM shg WHERE shg_code = ?",
        [shg_code],
      );
      breadcrumb.push({
        level: "shg",
        id: shg_code,
        label: s ? s.shg_name : shg_code,
      });
    }
    if (member_code) {
      const [[m]] = await pool.query(
        "SELECT member_name FROM members WHERE member_code = ?",
        [member_code],
      );
      breadcrumb.push({
        level: "member",
        id: member_code,
        label: m ? m.member_name : member_code,
      });
    }

    if (member_code) {
      const [[member]] = await pool.query(
        "SELECT * FROM members WHERE member_code = ?",
        [member_code],
      );
      const [[survey]] = await pool.query(
        "SELECT * FROM surveys WHERE member_code = ? ORDER BY survey_id DESC LIMIT 1",
        [member_code],
      );
      return res.json({
        breadcrumb,
        level: "detail",
        member: member || null,
        survey: survey || null,
      });
    }

    if (shg_code) {
      const [rows] = await pool.query(
        // Each row is one person, so the geography aggregates have no meaning
        // here — these are the per-member equivalents of the same figures.
        //
        // LATEST_SURVEY_JOIN rather than a plain LEFT JOIN on surveys: a member
        // with more than one survey row previously appeared once per survey,
        // duplicating them in the list.
        `SELECT m.member_code AS id, m.member_name AS label, m.phone_no,
                m.flood_affected, m.mmua_grant,
                ls.survey_id, ls.survey_date, ls.survey_status,
                ls.agriculture_affected, ls.enterprise_affected,
                COALESCE(ls.agriculture_total_loss_amount, 0) AS agriculture_total_loss,
                COALESCE(ls.enterprise_total_loss_amount, 0)  AS enterprise_total_loss,
                COALESCE(ls.livestock_total_loss_amount, 0)   AS livestock_total_loss,
                COALESCE(ls.shg_loan_outstanding, 0) + COALESCE(ls.bank_loan_outstanding, 0) +
                COALESCE(ls.pmfme_outstanding, 0) + COALESCE(ls.cef_outstanding, 0) +
                COALESCE(ls.agey_outstanding, 0)              AS total_outstanding_loan
         FROM members m
         LEFT JOIN (
           SELECT s1.* FROM surveys s1
           INNER JOIN (
             SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
           ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id
         ) ls ON ls.member_code = m.member_code
         WHERE m.shg_code = ? ${affectedOnly ? "AND m.flood_affected = 1" : ""} ORDER BY m.member_name`,
        [shg_code],
      );
      return res.json({ breadcrumb, level: "member", rows });
    }

    // SHG level. members.shg_code is always populated, so it groups directly.
    if (village_id) {
      const [rows] = await pool.query(
        impactQuery({
          table: "shg",
          alias: "sh",
          idCol: "shg_code",
          nameCol: "shg_name",
          memberGeoCol: "shg_code",
          indexHint: "",
          memberWhere:
            "m.shg_code IN (SELECT shg_code FROM shg WHERE village_id = ?)",
          surveyWhere: "village_id = ?",
          entityWhere: "sh.village_id = ?",
        }),
        [village_id, village_id, village_id, village_id, village_id],
      );
      return res.json({ breadcrumb, level: "shg", rows });
    }

    const indexes = await availableIndexes();
    const hintFor = (name) => (indexes.has(name) ? `FORCE INDEX (${name})` : "");

    // Village level. Grouped on COALESCE(village_id, SHG's village_id) because
    // members.village_id is NULL for a large share of rows; grouping on the raw
    // column would silently drop those members from their village's counts.
    // Scoped by panchayat_id, which is always populated and indexed.
    if (panchayat_id) {
      const [rows] = await pool.query(
        impactQuery({
          table: "villages",
          alias: "v",
          idCol: "village_id",
          nameCol: "village_name",
          memberGeoCol: "village_id",
          indexHint: "",
          geoExpr: "COALESCE(m.village_id, msh.village_id)",
          geoJoin: "LEFT JOIN shg msh ON msh.shg_code = m.shg_code",
          memberWhere: "m.panchayat_id = ?",
          surveyWhere: "panchayat_id = ?",
          entityWhere: "v.panchayat_id = ?",
        }),
        [panchayat_id, panchayat_id, panchayat_id, panchayat_id, panchayat_id],
      );
      return res.json({ breadcrumb, level: "village", rows });
    }

    // GP level — the Block Admin's landing view.
    if (block_id) {
      const [rows] = await pool.query(
        impactQuery({
          table: "panchayats",
          alias: "p",
          idCol: "panchayat_id",
          nameCol: "panchayat_name",
          memberGeoCol: "panchayat_id",
          indexHint: hintFor("idx_members_panchayat_flood"),
          memberWhere:
            "m.panchayat_id IN (SELECT panchayat_id FROM panchayats WHERE block_id = ?)",
          surveyWhere: "block_id = ?",
          entityWhere: "p.block_id = ?",
        }),
        [block_id, block_id, block_id, block_id, block_id],
      );
      return res.json({ breadcrumb, level: "gp", rows });
    }

    // Block level — the District Admin's landing view.
    if (district_id) {
      const [rows] = await pool.query(
        impactQuery({
          table: "blocks",
          alias: "b",
          idCol: "block_id",
          nameCol: "block_name",
          memberGeoCol: "block_id",
          indexHint: hintFor("idx_members_block_flood"),
          memberWhere:
            "m.block_id IN (SELECT block_id FROM blocks WHERE district_id = ?)",
          surveyWhere: "district_id = ?",
          entityWhere: "b.district_id = ?",
        }),
        [district_id, district_id, district_id, district_id, district_id],
      );
      return res.json({ breadcrumb, level: "block", rows });
    }

    // District level — the State Admin's landing view. Only flood-affected
    // districts (districts.flood_status = 1) are listed here.
    if (role !== "state_admin")
      return res.status(403).json({ error: "Not permitted at this level" });
    const [rows] = await pool.query(
      impactQuery({
        table: "districts",
        alias: "d",
        idCol: "district_id",
        nameCol: "district_name",
        memberGeoCol: "district_id",
        indexHint: hintFor("idx_members_district_flood"),
        memberWhere:
          "m.district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)",
        surveyWhere:
          "district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)",
        entityWhere: "d.flood_status = 1",
      }),
    );
    return res.json({ breadcrumb, level: "district", rows });
  }),
);

module.exports = router;
