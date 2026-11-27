'use strict';

/**
 * Admin-facing view of restoration plans.
 *
 * The cadre side (restoration.routes.js) is where plans are WRITTEN, one
 * household at a time, scoped to the cadre's own block. This is the read side:
 * District -> Block -> GP -> Village -> SHG -> Member, the same drilldown the
 * validation module uses, plus a full CSV export.
 *
 * Kept in its own file rather than added to restoration.routes.js because the
 * two have opposite scoping rules. The cadre endpoints answer "which of MY
 * eligible members still need a plan"; these answer "what has been planned
 * anywhere I am allowed to look". Folding them together would mean every query
 * carrying a role switch, which is how a block admin ends up seeing another
 * block's data by accident.
 *
 * Roles
 * -----
 *   state_admin     every district
 *   district_admin  their own district
 *   block_admin     their own block
 *
 * Read-only for all three: a plan is the cadre's record of what the household
 * intends, and an admin editing it after the fact would leave no trace of who
 * changed what. Enforced by there being no write endpoint here at all.
 *
 * Scope is enforced twice, deliberately. requireRole says which ROLES may call
 * these; outOfScope re-derives the row's real district/block from the database
 * and checks it against the caller's own. Without the second check a block
 * admin could read another block simply by putting its village_id in the URL.
 */

const express = require('express');
const pool = require('../config/db');
const { verifyToken, requireRole, scopeFilter } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');
const { EXPORT_COLUMNS } = require('../config/restorationExport');
// The same guard /records uses: FORCE INDEX naming an index that does not
// exist is a hard error, not an ignorable hint.
const { availableIndexes } = require('../config/memberIndexes');

const router = express.Router();
router.use(verifyToken);
router.use(requireRole('state_admin', 'district_admin', 'block_admin'));

/**
 * Reject a row whose district/block sits outside the caller's own.
 * Same contract as the one in validation.routes.js. A state admin passes
 * everything.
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
 * The newest survey per member.
 *
 * `surveys` has no unique constraint on member_code, so a member with two rows
 * would otherwise be counted twice and appear twice in every list here.
 */
const LATEST_SURVEY = `
  SELECT s1.* FROM surveys s1
  INNER JOIN (
    SELECT member_code, MAX(survey_id) AS max_id FROM surveys GROUP BY member_code
  ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id`;

/**
 * Latest survey per member, scoped to one level.
 *
 * Deliberately NOT filtered to survey_status = 1, unlike the /records
 * equivalent. Restoration eligibility is "the member's latest survey is
 * APPROVED", and an approved survey is by definition a finished one — adding a
 * status filter as well would silently drop any approved survey whose status
 * column disagrees, and the count on this page would then contradict the member
 * list one click below it.
 */
function latestSurvey(scope) {
  return `
    SELECT s1.member_code, s1.validate
    FROM surveys s1
    INNER JOIN (
      SELECT member_code, MAX(survey_id) AS max_id
      FROM surveys${scope ? ` WHERE ${scope}` : ''} GROUP BY member_code
    ) s2 ON s2.member_code = s1.member_code AND s2.max_id = s1.survey_id`;
}

/**
 * The four columns this page shows at every geography level:
 *
 *   Total Members      everyone on the roster
 *   Affected Members   flood_affected = 1
 *   Survey Approved    of those, whose latest survey is approved — the pool
 *                      that is ELIGIBLE for a restoration plan
 *   Restoration Count  how many of them actually have one
 *
 * Read left to right it is a funnel, which is the point: the gap between the
 * last two columns is the outstanding work, visible without opening anything.
 *
 * Three separate derived tables rather than one joined pass, for the reason
 * spelled out at length in records.routes.js impactQuery(): joining `members`
 * to `surveys` directly multiplies rows before grouping and forces a read of
 * every matching member row. `indexHint` matters for the same reason there —
 * SUM(CASE WHEN flood_affected ...) needs flood_affected alongside the
 * geography column, and only the covering indexes from migration 016 answer
 * that from the index alone.
 *
 * `rs` is driven by `restorations` rather than by `members`: it holds one row
 * per planned household (hundreds, not millions), so leading with it makes the
 * count a small scan plus one primary-key lookup per row. Leading with members
 * would re-scan the whole roster to find the few that have a plan.
 *
 * PARAMETER ORDER — placeholders come in this sequence:
 *   1. memberWhere   (ms, the member counts)
 *   2. surveyWhere   (ss, inside the MAX() pass)
 *   3. memberWhere   (ss, the outer member join)
 *   4. memberWhere   (rs, the restoration counts)
 *   5. entityWhere   (the outer list of entities)
 * Every call site scopes on a single id, so each passes that value five times.
 */
function restorationImpactQuery({
  table, alias, idCol, nameCol, memberGeoCol, indexHint,
  memberWhere, surveyWhere, entityWhere,
  // The village level needs these: members.village_id is NULL for a large
  // share of rows, so it groups on COALESCE(m.village_id, msh.village_id) with
  // the SHG joined in. Every other level groups on its own column.
  geoExpr, geoJoin = '',
}) {
  const geo = geoExpr || `m.${memberGeoCol}`;
  return `
    SELECT ${alias}.${idCol} AS id, ${alias}.${nameCol} AS label,
           COALESCE(ms.total_members, 0)      AS total_members,
           COALESCE(ms.affected_members, 0)   AS affected_members,
           COALESCE(ss.survey_approved, 0)    AS survey_approved,
           COALESCE(rs.restoration_count, 0)  AS restoration_count
    FROM ${table} ${alias}
    LEFT JOIN (
      SELECT ${geo} AS geo_id,
             COUNT(*) AS total_members,
             SUM(CASE WHEN m.flood_affected = 1 THEN 1 ELSE 0 END) AS affected_members
      FROM members m ${indexHint}
      ${geoJoin}
      WHERE ${memberWhere}
      GROUP BY ${geo}
    ) ms ON ms.geo_id = ${alias}.${idCol}
    LEFT JOIN (
      SELECT ${geo} AS geo_id,
             COUNT(DISTINCT CASE WHEN s.validate = 1 THEN m.member_code END) AS survey_approved
      FROM (${latestSurvey(surveyWhere)}) s
      JOIN members m ON m.member_code = s.member_code
      ${geoJoin}
      WHERE m.flood_affected = 1 AND ${memberWhere}
      GROUP BY ${geo}
    ) ss ON ss.geo_id = ${alias}.${idCol}
    LEFT JOIN (
      SELECT ${geo} AS geo_id, COUNT(*) AS restoration_count
      FROM restorations r
      JOIN members m ON m.member_code = r.member_code
      ${geoJoin}
      WHERE ${memberWhere}
      GROUP BY ${geo}
    ) rs ON rs.geo_id = ${alias}.${idCol}
    WHERE ${entityWhere}
    ORDER BY ${alias}.${nameCol}
  `;
}

/**
 * GET /api/restoration-records/browse
 *
 * The drilldown: District > Block > GP > Village > SHG > Member, one level per
 * request, shaped exactly like /records/browse so the two screens behave the
 * same way. Returns a server-resolved `breadcrumb` (so a direct URL or a page
 * refresh renders the whole trail without extra round-trips) plus `rows` for
 * the level below.
 *
 * SCOPE is forced from the role, never read from the query, exactly as
 * /records/browse does it: a district admin's district_id and a block admin's
 * district + block overwrite whatever the URL asked for. A request for someone
 * else's geography is therefore answered with the caller's OWN data rather than
 * a 403 — the same contract the records screen has always had. The strict
 * refusal still applies where re-scoping is impossible: /plan/:member_code is
 * keyed by a member, so it 403s instead.
 */
router.get(
  '/browse',
  asyncHandler(async (req, res) => {
    const role = req.user.role;
    let { district_id, block_id, panchayat_id, village_id, shg_code, member_code } = req.query;

    if (role === 'district_admin') district_id = req.user.district_id;
    if (role === 'block_admin') {
      district_id = req.user.district_id;
      block_id = req.user.block_id;
    }

    const breadcrumb = [];
    const crumb = async (level, id, sql, col) => {
      const [[row]] = await pool.query(sql, [id]);
      breadcrumb.push({ level, id, label: row ? row[col] : id });
    };
    if (district_id) await crumb('district', district_id, 'SELECT district_name FROM districts WHERE district_id = ?', 'district_name');
    if (block_id) await crumb('block', block_id, 'SELECT block_name FROM blocks WHERE block_id = ?', 'block_name');
    if (panchayat_id) await crumb('gp', panchayat_id, 'SELECT panchayat_name FROM panchayats WHERE panchayat_id = ?', 'panchayat_name');
    if (village_id) await crumb('village', village_id, 'SELECT village_name FROM villages WHERE village_id = ?', 'village_name');
    if (shg_code) await crumb('shg', shg_code, 'SELECT shg_name FROM shg WHERE shg_code = ?', 'shg_name');
    if (member_code) await crumb('member', member_code, 'SELECT member_name FROM members WHERE member_code = ?', 'member_name');

    // Member level — one row per person, so the geography aggregates above have
    // no meaning here. This is the state of each household's plan instead.
    //
    // Members WITHOUT an approved survey are listed too, rather than filtered
    // out. They are the ones an admin most needs to see: a member showing
    // "Survey Not Approved" explains why no plan exists, where an absence from
    // the list would look like the cadre simply had not got to them.
    if (shg_code) {
      const [rows] = await pool.query(
        `SELECT m.member_code AS id, m.member_name AS label, m.phone_no,
                CASE WHEN s.validate = 1 THEN 1 ELSE 0 END AS survey_validated,
                r.restoration_id, r.updated_at AS planned_at,
                u.name AS planned_by_name
         FROM members m
         LEFT JOIN (${LATEST_SURVEY}) s ON s.member_code = m.member_code
         LEFT JOIN restorations r ON r.member_code = m.member_code
         LEFT JOIN cadres u ON u.id = r.created_by
         WHERE m.shg_code = ? AND m.flood_affected = 1
         ORDER BY m.member_name`,
        [shg_code]
      );
      return res.json({ breadcrumb, level: 'member', rows });
    }

    // SHG level. members.shg_code is always populated, so it groups directly.
    if (village_id) {
      const [rows] = await pool.query(
        restorationImpactQuery({
          table: 'shg', alias: 'sh', idCol: 'shg_code', nameCol: 'shg_name',
          memberGeoCol: 'shg_code', indexHint: '',
          memberWhere: 'm.shg_code IN (SELECT shg_code FROM shg WHERE village_id = ?)',
          surveyWhere: 'village_id = ?',
          entityWhere: 'sh.village_id = ?',
        }),
        [village_id, village_id, village_id, village_id, village_id]
      );
      return res.json({ breadcrumb, level: 'shg', rows });
    }

    // Village level. Grouped on COALESCE(village_id, SHG's village_id) because
    // members.village_id is NULL for a large share of rows; grouping on the raw
    // column would silently drop those members from their village's counts.
    if (panchayat_id) {
      const [rows] = await pool.query(
        restorationImpactQuery({
          table: 'villages', alias: 'v', idCol: 'village_id', nameCol: 'village_name',
          memberGeoCol: 'village_id', indexHint: '',
          geoExpr: 'COALESCE(m.village_id, msh.village_id)',
          geoJoin: 'LEFT JOIN shg msh ON msh.shg_code = m.shg_code',
          memberWhere: 'm.panchayat_id = ?',
          surveyWhere: 'panchayat_id = ?',
          entityWhere: 'v.panchayat_id = ?',
        }),
        [panchayat_id, panchayat_id, panchayat_id, panchayat_id, panchayat_id]
      );
      return res.json({ breadcrumb, level: 'village', rows });
    }

    const hintFor = async (name) => ((await availableIndexes()).has(name) ? `FORCE INDEX (${name})` : '');

    // GP level — the Block Admin's landing view.
    if (block_id) {
      const [rows] = await pool.query(
        restorationImpactQuery({
          table: 'panchayats', alias: 'p', idCol: 'panchayat_id', nameCol: 'panchayat_name',
          memberGeoCol: 'panchayat_id', indexHint: await hintFor('idx_members_panchayat_flood'),
          memberWhere: 'm.panchayat_id IN (SELECT panchayat_id FROM panchayats WHERE block_id = ?)',
          surveyWhere: 'block_id = ?',
          entityWhere: 'p.block_id = ?',
        }),
        [block_id, block_id, block_id, block_id, block_id]
      );
      return res.json({ breadcrumb, level: 'gp', rows });
    }

    // Block level — the District Admin's landing view.
    if (district_id) {
      const [rows] = await pool.query(
        restorationImpactQuery({
          table: 'blocks', alias: 'b', idCol: 'block_id', nameCol: 'block_name',
          memberGeoCol: 'block_id', indexHint: await hintFor('idx_members_block_flood'),
          memberWhere: 'm.block_id IN (SELECT block_id FROM blocks WHERE district_id = ?)',
          surveyWhere: 'district_id = ?',
          entityWhere: 'b.district_id = ?',
        }),
        [district_id, district_id, district_id, district_id, district_id]
      );
      return res.json({ breadcrumb, level: 'block', rows });
    }

    // District level — the State Admin's landing view. Only flood-affected
    // districts are listed, matching /records.
    if (role !== 'state_admin') return res.status(403).json({ error: 'Not permitted at this level' });
    const [rows] = await pool.query(
      restorationImpactQuery({
        table: 'districts', alias: 'd', idCol: 'district_id', nameCol: 'district_name',
        memberGeoCol: 'district_id', indexHint: await hintFor('idx_members_district_flood'),
        memberWhere: 'm.district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)',
        surveyWhere: 'district_id IN (SELECT district_id FROM districts WHERE flood_status = 1)',
        entityWhere: 'd.flood_status = 1',
      })
    );
    return res.json({ breadcrumb, level: 'district', rows });
  })
);

/**
 * GET /api/restoration-records/plan/:member_code
 *
 * One saved plan in full, for the View dialog: every stored column plus the
 * geography names, the cadre who entered it and the computed rank.
 *
 * 404 when the member has no plan — the caller only offers View on a row whose
 * restoration_id is set, so reaching this without one means the plan was
 * deleted underneath the page, and a clear 404 is better than an empty dialog.
 */
router.get(
  '/plan/:member_code',
  asyncHandler(async (req, res) => {
    const [[row]] = await pool.query(
      `SELECT r.*,
              -- What the household already owes, from their approved survey's
              -- five loan columns. Not stored on the plan: it belongs to the
              -- survey and would drift if copied.
              (COALESCE(s.shg_loan_outstanding, 0) + COALESCE(s.bank_loan_outstanding, 0)
               + COALESCE(s.pmfme_outstanding, 0) + COALESCE(s.cef_outstanding, 0)
               + COALESCE(s.agey_outstanding, 0)) AS existing_debt,
              m.member_name, m.phone_no, m.relation_name AS guardian_name,
              sh.shg_name,
              d.district_name, b.block_name, p.panchayat_name, v.village_name,
              u.name AS planned_by_name
       FROM restorations r
       JOIN members m ON m.member_code = r.member_code
       LEFT JOIN (${LATEST_SURVEY}) s ON s.member_code = r.member_code
       LEFT JOIN shg        sh ON sh.shg_code     = r.shg_code
       LEFT JOIN districts  d  ON d.district_id   = r.district_id
       LEFT JOIN blocks     b  ON b.block_id      = r.block_id
       LEFT JOIN panchayats p  ON p.panchayat_id  = r.panchayat_id
       LEFT JOIN villages   v  ON v.village_id    = r.village_id
       LEFT JOIN cadres     u  ON u.id            = r.created_by
       WHERE r.member_code = ?`,
      [req.params.member_code]
    );
    if (!row) return res.status(404).json({ error: 'No restoration plan for this member' });
    const denied = outOfScope(req.user, row);
    if (denied) return res.status(denied.status).json({ error: denied.message });
    res.json(row);
  })
);


/**
 * GET /api/restoration-records/full-export
 *
 * Every saved restoration plan the caller is allowed to see, one row each,
 * for the "Download Full Details" button.
 *
 * Scope comes from the ROLE, never from the request: State Admin gets every
 * plan in the state, District Admin their own district, Block Admin their own
 * block. There is no query parameter that widens it, so a district admin
 * cannot pull the state file by editing a URL.
 *
 * No row cap. The on-screen counts and the spreadsheet have to agree, and a
 * silently truncated export that disagrees with them is worse than a large
 * file — the same reasoning as the survey full-export. The ceiling is the
 * number of households planned, which is bounded by the eligible population
 * rather than by the 3.8M-row members table.
 *
 * Scoped on the restoration's OWN district_id/block_id, which were copied from
 * the member when the plan was saved, so the export cannot drift from the
 * geography the plan was filed under.
 */
router.get(
  '/full-export',
  asyncHandler(async (req, res) => {
    const scope = scopeFilter(req.user, {
      districtCol: 'r.district_id',
      blockCol: 'r.block_id',
    });
    const cols = EXPORT_COLUMNS.map(([alias, expr]) => `${expr} AS \`${alias}\``).join(',\n              ');

    const [rows] = await pool.query(
      `SELECT ${cols}
       FROM restorations r
       JOIN members m ON m.member_code = r.member_code
       LEFT JOIN shg        sh ON sh.shg_code     = r.shg_code
       LEFT JOIN districts  d  ON d.district_id   = r.district_id
       LEFT JOIN blocks     b  ON b.block_id      = r.block_id
       LEFT JOIN panchayats p  ON p.panchayat_id  = r.panchayat_id
       LEFT JOIN villages   v  ON v.village_id    = r.village_id
       LEFT JOIN cadres     u  ON u.id            = r.created_by
       WHERE ${scope.clause}
       ORDER BY d.district_name, b.block_name, p.panchayat_name, v.village_name,
                sh.shg_name, m.member_name`,
      scope.params
    );

    // The scope's own name, so the download can be called after the place it
    // covers. The client cannot work this out: an admin's token carries their
    // district_id and block_id but no names.
    let scope_name = 'State';
    if (req.user.role === 'district_admin') {
      const [[d]] = await pool.query('SELECT district_name FROM districts WHERE district_id = ?', [req.user.district_id]);
      scope_name = (d && d.district_name) || 'District';
    } else if (req.user.role === 'block_admin') {
      const [[b]] = await pool.query('SELECT block_name FROM blocks WHERE block_id = ?', [req.user.block_id]);
      scope_name = (b && b.block_name) || 'Block';
    }

    res.json({ total: rows.length, scope: req.user.role, scope_name, rows });
  })
);

module.exports = router;
