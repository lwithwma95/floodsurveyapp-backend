'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const { verifyToken, requireRole } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();
router.use(verifyToken);

// Which roles a given role is allowed to create. Cadre accounts are no longer
// admin-provisioned here — they self-register via /api/cadre/register and are
// approved by a Block Admin.
function canCreate(creatorRole, targetRole) {
  if (creatorRole === 'state_admin') return targetRole === 'district_admin';
  if (creatorRole === 'district_admin') return targetRole === 'block_admin';
  return false;
}

// Which roles each admin may see and act on. A State Admin now manages both
// tiers (the Admins tab has a District Admins and a Block Admins view); a
// District Admin is still limited to Block Admins inside their own district.
const MANAGEABLE_ROLES = {
  state_admin: ['district_admin', 'block_admin'],
  district_admin: ['block_admin'],
};

/**
 * Guard for any write against another user's row.
 *
 * Returns the target row when the caller is allowed to act on it, otherwise
 * null. Two separate checks, both needed:
 *   - role: a District Admin must not touch a District or State Admin.
 *   - district: a District Admin must not touch a Block Admin in someone
 *     else's district.
 * Without the second, any District Admin could edit or deactivate every Block
 * Admin in the state simply by guessing a user_id.
 */
async function loadManageableUser(actor, id) {
  const [[target]] = await pool.query(
    'SELECT user_id, username, name, role, district_id, block_id, phone, status FROM users WHERE user_id = ?',
    [id]
  );
  if (!target) return null;
  if (!(MANAGEABLE_ROLES[actor.role] || []).includes(target.role)) return null;
  if (actor.role === 'district_admin' && target.district_id !== actor.district_id) return null;
  return target;
}

router.get(
  '/',
  requireRole('state_admin', 'district_admin'),
  asyncHandler(async (req, res) => {
    const allowed = MANAGEABLE_ROLES[req.user.role] || [];
    // ?role= picks the tier to list. Defaults to the first one the caller may
    // manage, which keeps the existing callers (no param) working unchanged.
    const role = req.query.role && allowed.includes(req.query.role) ? req.query.role : allowed[0];

    const clauses = ['role = ?'];
    const params = [role];
    if (req.user.role === 'district_admin') {
      clauses.push('district_id = ?');
      params.push(req.user.district_id);
    }
    const [rows] = await pool.query(
      `SELECT u.user_id, u.username, u.name, u.role, u.district_id, u.block_id, u.phone,
              u.status, u.created_at, d.district_name, b.block_name
         FROM users u
         LEFT JOIN districts d ON d.district_id = u.district_id
         LEFT JOIN blocks    b ON b.block_id    = u.block_id
        WHERE ${clauses.map((c) => `u.${c}`).join(' AND ')}
        ORDER BY u.created_at DESC`,
      params
    );
    res.json(rows);
  })
);

router.post(
  '/',
  requireRole('state_admin', 'district_admin'),
  asyncHandler(async (req, res) => {
    const { username, password, name, role, district_id, block_id, phone } = req.body;
    if (!username || !password || !name || !role) {
      return res.status(400).json({ error: 'username, password, name, role are required' });
    }
    if (!canCreate(req.user.role, role)) {
      return res.status(403).json({ error: `${req.user.role} cannot create ${role} accounts` });
    }

    // Force the new user's scope to fall within the creator's own scope.
    let finalDistrictId = district_id || null;
    let finalBlockId = block_id || null;
    if (req.user.role === 'district_admin') {
      finalDistrictId = req.user.district_id;
    }
    if (!finalDistrictId) {
      return res.status(400).json({ error: 'district_id is required for this role' });
    }
    if (role === 'block_admin' && !finalBlockId) {
      return res.status(400).json({ error: 'block_id is required for this role' });
    }

    const password_hash = await bcrypt.hash(password, 10);
    try {
      const [result] = await pool.query(
        `INSERT INTO users (username, password_hash, name, role, district_id, block_id, phone, created_by)
       VALUES (?,?,?,?,?,?,?,?)`,
        [username, password_hash, name, role, finalDistrictId, finalBlockId, phone || null, req.user.id]
      );
      res
        .status(201)
        .json({ user_id: result.insertId, username, name, role, district_id: finalDistrictId, block_id: finalBlockId });
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Username already exists' });
      throw err;
    }
  })
);

/**
 * Edit an admin's login email and phone number.
 *
 * Only those two fields. Name, role and geography are deliberately not editable
 * here — changing a district admin's district would silently move every account
 * they created out from under them, and that needs to be a considered action,
 * not a side effect of correcting a typo in an email address.
 */
router.put(
  '/:id',
  requireRole('state_admin', 'district_admin'),
  asyncHandler(async (req, res) => {
    const target = await loadManageableUser(req.user, req.params.id);
    if (!target) return res.status(404).json({ error: 'User not found' });

    const username = (req.body.username || '').trim();
    // Phone is optional: an empty string clears it, so distinguish "not sent"
    // from "sent empty" rather than treating both as no-change.
    const rawPhone = req.body.phone === undefined ? target.phone : String(req.body.phone).trim();
    const phone = rawPhone === '' ? null : rawPhone;

    if (!username) return res.status(400).json({ error: 'Email (username) is required' });
    if (username.length > 50) return res.status(400).json({ error: 'Email must be 50 characters or fewer' });
    if (phone && !/^\d{10}$/.test(phone)) {
      return res.status(400).json({ error: 'Phone must be exactly 10 digits' });
    }

    try {
      await pool.query('UPDATE users SET username = ?, phone = ? WHERE user_id = ?', [
        username,
        phone,
        target.user_id,
      ]);
    } catch (err) {
      // username carries a UNIQUE key; surface the clash instead of a 500.
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ error: 'That email is already in use by another account' });
      }
      throw err;
    }
    res.json({ ...target, username, phone });
  })
);

router.put(
  '/:id/status',
  requireRole('state_admin', 'district_admin'),
  asyncHandler(async (req, res) => {
    const { status } = req.body;
    if (!['active', 'inactive'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
    // This previously updated by id alone, with no check on who the target was.
    // Any District Admin could deactivate a State Admin — or any Block Admin in
    // another district — just by guessing a user_id.
    const target = await loadManageableUser(req.user, req.params.id);
    if (!target) return res.status(404).json({ error: 'User not found' });
    await pool.query('UPDATE users SET status = ? WHERE user_id = ?', [status, target.user_id]);
    res.json({ ok: true });
  })
);

module.exports = router;
