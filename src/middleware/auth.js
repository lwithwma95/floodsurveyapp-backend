'use strict';

const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'floodsurvey_dev_secret_change_me_in_production';

function verifyToken(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing auth token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

/**
 * Returns a { clause, params } SQL WHERE fragment (without leading "WHERE"/"AND")
 * that scopes a query to the logged-in user's role, given the table's column names
 * for district/block. Returns clause === '1=1' for state_admin (no scoping).
 */
function scopeFilter(user, { districtCol = 'district_id', blockCol = 'block_id' } = {}) {
  if (user.role === 'state_admin') return { clause: '1=1', params: [] };
  if (user.role === 'district_admin') return { clause: `${districtCol} = ?`, params: [user.district_id] };
  // block_admin and cadre are both scoped to their block
  return { clause: `${blockCol} = ?`, params: [user.block_id] };
}

module.exports = { verifyToken, requireRole, scopeFilter, JWT_SECRET };
