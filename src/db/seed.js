'use strict';

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pool = require('../config/db');

async function main() {
  const username = 'stateadmin';
  const password = process.env.SEED_STATE_ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
  const hash = await bcrypt.hash(password, 10);

  const [existing] = await pool.query('SELECT user_id FROM users WHERE username = ?', [username]);
  if (existing[0]) {
    await pool.query('UPDATE users SET password_hash = ?, status = "active" WHERE username = ?', [hash, username]);
    console.log(`State admin '${username}' already existed — password reset.`);
  } else {
    await pool.query(
      `INSERT INTO users (username, password_hash, name, role, status) VALUES (?, ?, 'State Administrator', 'state_admin', 'active')`,
      [username, hash]
    );
    console.log(`State admin created.`);
  }
  console.log(`username: ${username}`);
  console.log(`password: ${password}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
