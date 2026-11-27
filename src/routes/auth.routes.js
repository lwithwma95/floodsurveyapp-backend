'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const { JWT_SECRET, verifyToken } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');

const router = express.Router();

router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'username and password required' });

    const [rows] = await pool.query('SELECT * FROM users WHERE username = ?', [username]);
    const user = rows[0];
    if (!user || user.status !== 'active') return res.status(401).json({ error: 'Invalid credentials' });

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

    const payload = {
      id: user.user_id,
      username: user.username,
      name: user.name,
      role: user.role,
      district_id: user.district_id,
      block_id: user.block_id,
    };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '12h' });
    res.json({ token, user: payload });
  })
);

// Cadre login: phone + date of birth, no password (matches the cadres table schema).
router.post(
  '/cadre-login',
  asyncHandler(async (req, res) => {
    const { phone, date_of_birth } = req.body;
    if (!phone || !date_of_birth) return res.status(400).json({ error: 'phone and date_of_birth required' });

    const [rows] = await pool.query(
      `SELECT c.*, pr.role_name AS primary_role_name
       FROM cadres c LEFT JOIN roles pr ON pr.role_id = c.primary_role_id
       WHERE c.phone = ? AND c.date_of_birth = ?`,
      [phone, date_of_birth]
    );
    const cadre = rows[0];
    if (!cadre) return res.status(401).json({ error: 'Invalid phone number or date of birth' });
    if (cadre.status !== 'approved') {
      // A rejected cadre can re-apply, so point them at that instead of a dead
      // end — /register puts their existing row back to pending for review.
      return res.status(403).json({
        error:
          cadre.status === 'rejected'
            ? 'Your registration was rejected. You can register again with corrected details for your Block Admin to review.'
            : 'Your registration is pending approval. Please contact your Block Admin.',
        status: cadre.status,
      });
    }

    const payload = {
      id: cadre.id,
      name: cadre.name,
      role: 'cadre',
      district_id: cadre.district_id,
      block_id: cadre.block_id,
      phone: cadre.phone,
      designation: cadre.primary_role_name,
    };
    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '12h' });
    res.json({ token, user: payload });
  })
);

router.get('/me', verifyToken, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;
