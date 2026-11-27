'use strict';

const express = require('express');
const pool = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();

// GET /api/cadre/roles - public, powers the registration form's role dropdowns
router.get(
  '/roles',
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query('SELECT role_id, role_name, tier FROM roles ORDER BY role_name');
    res.json(rows);
  })
);

// POST /api/cadre/register - public self-registration, starts as 'pending'
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const {
      member_code,
      name,
      guardian_name,
      phone,
      email,
      date_of_birth,
      gender,
      primary_role_id,
      secondary_role_id,
      district_id,
      block_id,
      clf_code,
      vo_code,
    } = req.body;

    if (!name || !phone || !date_of_birth || !primary_role_id || !district_id || !block_id) {
      return res.status(400).json({
        error: 'name, phone, date_of_birth, primary_role_id, district_id, block_id are required',
      });
    }

    // A rejected cadre is allowed to correct their details and apply again,
    // which puts the SAME row back to 'pending' for the Block Admin to review.
    // Reusing the row rather than inserting a second one keeps member_code
    // unique and keeps the approve/reject history on one record.
    //
    // member_code is the table's unique key; phone is deliberately checked
    // second because the imported cadre dataset contains duplicate phone
    // numbers, so a phone match alone is not proof of the same person.
    const lookups = [];
    if (member_code) lookups.push(['member_code = ?', member_code]);
    lookups.push(['phone = ?', phone]);

    let existing = null;
    for (const [clause, value] of lookups) {
      const [rows] = await pool.query(`SELECT id, status FROM cadres WHERE ${clause} ORDER BY id LIMIT 1`, [value]);
      if (rows[0]) {
        existing = rows[0];
        break;
      }
    }

    if (existing) {
      if (existing.status !== 'rejected') {
        return res.status(409).json({
          error:
            existing.status === 'pending'
              ? 'A registration with this phone number or member code is already awaiting approval.'
              : 'A cadre with this phone number or member code is already registered.',
          status: existing.status,
        });
      }

      // Clearing approved_by/approved_at drops the stale rejection stamp, so the
      // Block Admin sees a clean pending row rather than one that still looks
      // like it was actioned.
      await pool.query(
        `UPDATE cadres SET member_code=?, name=?, guardian_name=?, phone=?, email=?, date_of_birth=?, gender=?,
                primary_role_id=?, secondary_role_id=?, district_id=?, block_id=?, clf_code=?, vo_code=?,
                status='pending', approved_by=NULL, approved_at=NULL
         WHERE id=?`,
        [
          member_code || null,
          name,
          guardian_name || null,
          phone,
          email || null,
          date_of_birth,
          gender || null,
          primary_role_id,
          secondary_role_id || null,
          district_id,
          block_id,
          clf_code || null,
          vo_code || null,
          existing.id,
        ]
      );
      return res.status(200).json({ cadre_id: existing.id, status: 'pending', resubmitted: true });
    }

    try {
      const [result] = await pool.query(
        `INSERT INTO cadres
          (member_code, name, guardian_name, phone, email, date_of_birth, gender,
           primary_role_id, secondary_role_id, district_id, block_id, clf_code, vo_code)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          member_code || null,
          name,
          guardian_name || null,
          phone,
          email || null,
          date_of_birth,
          gender || null,
          primary_role_id,
          secondary_role_id || null,
          district_id,
          block_id,
          clf_code || null,
          vo_code || null,
        ]
      );
      res.status(201).json({ cadre_id: result.insertId, status: 'pending' });
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ error: 'A cadre with this phone number or member code is already registered' });
      }
      throw err;
    }
  })
);

router.use(verifyToken);

// GET /api/cadre/pending?status=pending|approved|rejected - Block Admin only, scoped to their block
router.get(
  '/pending',
  requireRole('block_admin'),
  asyncHandler(async (req, res) => {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const [rows] = await pool.query(
      `SELECT c.id AS cadre_id, c.*,
              pr.role_name AS primary_role_name, sr.role_name AS secondary_role_name,
              -- The short form the approvals table shows in its Designation
              -- column. The full name rides along for the detail dialog and
              -- for search, so typing Krishi still finds a row labelled KS.
              pr.acronym AS primary_role_acronym, sr.acronym AS secondary_role_acronym
       FROM cadres c
       LEFT JOIN roles pr ON pr.role_id = c.primary_role_id
       LEFT JOIN roles sr ON sr.role_id = c.secondary_role_id
       WHERE c.block_id = ? AND c.status = ?
       ORDER BY c.created_at DESC`,
      [req.user.block_id, status]
    );
    res.json(rows);
  })
);

router.put(
  '/:id/approve',
  requireRole('block_admin'),
  asyncHandler(async (req, res) => {
    const [result] = await pool.query(
      `UPDATE cadres SET status='approved', approved_by=?, approved_at=NOW()
       WHERE id=? AND block_id=? AND status='pending'`,
      [req.user.id, req.params.id, req.user.block_id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found or not pending' });
    res.json({ ok: true });
  })
);

// Reject works from 'pending' (initial review) or 'approved' (revoke an approval).
router.put(
  '/:id/reject',
  requireRole('block_admin'),
  asyncHandler(async (req, res) => {
    const [result] = await pool.query(
      `UPDATE cadres SET status='rejected', approved_by=?, approved_at=NOW()
       WHERE id=? AND block_id=? AND status IN ('pending','approved')`,
      [req.user.id, req.params.id, req.user.block_id]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found in this block' });
    res.json({ ok: true });
  })
);

// PUT /api/cadre/:id - Block Admin edits a cadre's details (e.g. to correct data
// after approval), scoped to their own block.
router.put(
  '/:id',
  requireRole('block_admin'),
  asyncHandler(async (req, res) => {
    const {
      name,
      guardian_name,
      phone,
      email,
      date_of_birth,
      gender,
      primary_role_id,
      secondary_role_id,
      member_code,
      clf_code,
      vo_code,
    } = req.body;
    if (!name || !phone || !date_of_birth || !primary_role_id) {
      return res.status(400).json({ error: 'name, phone, date_of_birth, primary_role_id are required' });
    }
    const [result] = await pool.query(
      `UPDATE cadres SET name=?, guardian_name=?, phone=?, email=?, date_of_birth=?, gender=?,
              primary_role_id=?, secondary_role_id=?, member_code=?, clf_code=?, vo_code=?
       WHERE id=? AND block_id=?`,
      [
        name,
        guardian_name || null,
        phone,
        email || null,
        date_of_birth,
        gender || null,
        primary_role_id,
        secondary_role_id || null,
        member_code || null,
        clf_code || null,
        vo_code || null,
        req.params.id,
        req.user.block_id,
      ]
    );
    if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found in this block' });
    res.json({ ok: true });
  })
);

// GET /api/cadre/my-stats - Cadre only: their own survey count, GP-wise
router.get(
  '/my-stats',
  requireRole('cadre'),
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query(
      `SELECT p.panchayat_name, s.panchayat_id, COUNT(*) AS count
       FROM surveys s
       JOIN panchayats p ON p.panchayat_id = s.panchayat_id
       WHERE s.surveyed_by = ?
       GROUP BY s.panchayat_id, p.panchayat_name
       ORDER BY count DESC`,
      [req.user.id]
    );
    const [[totals]] = await pool.query('SELECT COUNT(*) AS total FROM surveys WHERE surveyed_by = ?', [req.user.id]);
    res.json({ total: totals.total, byGp: rows });
  })
);

module.exports = router;
