const { Pool } = require('pg');
require('dotenv').config();
const { isTransient, cleanParam } = require('./lib/dbErrors');

const connectionString = process.env.DATABASE_URL || 'postgresql://localhost:5432/postgres';
console.log('Connecting to PostgreSQL...');

const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('PostgreSQL pool error:', err.message);
});

async function query(sql, params = [], retries = 2) {
  params = params.map(cleanParam);
  for (let i = 0; i <= retries; i++) {
    try {
      const client = await pool.connect();
      try {
        const result = await client.query(sql, params);
        return result;
      } finally {
        client.release();
      }
    } catch (err) {
      if (i === retries || !isTransient(err)) throw err;
      console.error('DB query retry', i + 1, err.message);
      await new Promise(r => setTimeout(r, 1000));
    }
  }
}

async function queryOne(sql, params = []) {
  const result = await query(sql, params);
  return result.rows[0] || null;
}

async function queryAll(sql, params = []) {
  const result = await query(sql, params);
  return result.rows;
}

async function exec(sql) {
  await query(sql);
}

// Run fn(q) inside one transaction, where q(sql, params) uses its connection.
// For "replace the snapshot" writes: a failing insert must not leave the old
// rows deleted and the new ones half written.
async function transaction(fn) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query('BEGIN');
    const out = await fn((sql, params = []) => client.query(sql, params.map(cleanParam)));
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) { broken = e; }
    throw err;
  } finally {
    client.release(broken);
  }
}

module.exports = { transaction, pool, query, queryOne, queryAll, exec };
