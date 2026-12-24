const express = require('express');
const { randomUUID } = require('crypto');
const { requireAuth, requireAdmin, requireApproved } = require('../middleware/authMiddleware');
const db = require('../db');
const { customerFilter, canSeeCustomer, requireUnrestricted } = require('../services/scopeService');

const router = express.Router();

// Guard for /:id routes of one customer.
async function requireCustomer(req, res, next) {
  if (await canSeeCustomer(req.user, req.params.id)) return next();
  res.status(403).json({ error: 'No access to this customer' });
}

// A domain may be re-pointed only between customers the user manages.
async function canEditDomain(user, domain) {
  const m = await db.queryOne('SELECT customer_id FROM domain_customers WHERE domain = $1', [domain]);
  return !m || canSeeCustomer(user, m.customer_id);
}

// --- Customers (collection) ---
router.get('/', requireAuth, requireApproved, async (req, res) => {
  const scoped = await customerFilter(req.user, 'c.id', 1);
  const customers = await db.queryAll(
    `SELECT c.*,
       (SELECT COUNT(*)::int FROM servers s WHERE s.customer_id = c.id) AS server_count
     FROM customers c
     ${scoped.sql ? 'WHERE ' + scoped.sql.replace(/^ AND /, '') : ''}
     ORDER BY c.name`,
    scoped.params
  );
  res.json(customers);
});

router.post('/', requireAuth, requireAdmin, requireUnrestricted, async (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required' });
  const r = await db.query(
    'INSERT INTO customers (name, description) VALUES ($1, $2) RETURNING id',
    [name, description || '']
  );
  res.json({ id: r.rows[0].id });
});

// --- Domain → customer mappings ---
// NOTE: these literal '/domains...' routes MUST be declared before the
// parameterized '/:id' routes below, or "domains" is captured as :id.
router.get('/domains', requireAuth, requireApproved, async (req, res) => {
  const scoped = await customerFilter(req.user, 'dc.customer_id', 1);
  const scopedSrv = await customerFilter(req.user, 'customer_id', 1);
  const mappings = await db.queryAll(
    `SELECT dc.domain, dc.customer_id, c.name AS customer_name
     FROM domain_customers dc LEFT JOIN customers c ON c.id = dc.customer_id
     WHERE TRUE${scoped.sql} ORDER BY dc.domain`,
    scoped.params
  );
  const seen = await db.queryAll(
    `SELECT DISTINCT lower(substring(hostname from position('.' in hostname) + 1)) AS domain
     FROM servers WHERE hostname LIKE '%.%'${scopedSrv.sql} ORDER BY 1`,
    scopedSrv.params
  );
  res.json({ mappings, domains: seen.map(d => d.domain) });
});

router.put('/domains', requireAuth, requireAdmin, async (req, res) => {
  const { domain, customer_id } = req.body;
  if (!domain || !customer_id) return res.status(400).json({ error: 'domain and customer_id required' });
  const d = String(domain).toLowerCase();
  if (!(await canSeeCustomer(req.user, customer_id)) || !(await canEditDomain(req.user, d))) return res.status(403).json({ error: 'No access to this customer' });
  await db.query(
    `INSERT INTO domain_customers (domain, customer_id) VALUES ($1, $2)
     ON CONFLICT (domain) DO UPDATE SET customer_id = $2`,
    [d, customer_id]
  );
  // Retro-apply to existing domain machines that have no owner yet.
  const r = await db.query(
    `UPDATE servers SET customer_id = $1
     WHERE customer_id IS NULL AND lower(substring(hostname from position('.' in hostname) + 1)) = $2`,
    [customer_id, d]
  );
  res.json({ success: true, applied: r.rowCount });
});

router.delete('/domains/:domain', requireAuth, requireAdmin, async (req, res) => {
  const d = String(req.params.domain).toLowerCase();
  if (!(await canEditDomain(req.user, d))) return res.status(403).json({ error: 'No access to this customer' });
  await db.query('DELETE FROM domain_customers WHERE domain = $1', [d]);
  res.json({ success: true });
});

// --- Single customer ---
router.put('/:id', requireAuth, requireAdmin, requireCustomer, async (req, res) => {
  const { name, description, active, cpu_threshold, memory_threshold, disk_threshold } = req.body;
  const c = await db.queryOne('SELECT * FROM customers WHERE id = $1', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const toThresh = (v, def) => v === undefined ? def : (v === '' || v === null ? null : (parseInt(v) || null));
  await db.query(
    `UPDATE customers SET name = $1, description = $2, active = $3,
       cpu_threshold = $4, memory_threshold = $5, disk_threshold = $6 WHERE id = $7`,
    [name || c.name, description !== undefined ? description : c.description,
     active !== undefined ? (active ? 1 : 0) : c.active,
     toThresh(cpu_threshold, c.cpu_threshold), toThresh(memory_threshold, c.memory_threshold),
     toThresh(disk_threshold, c.disk_threshold), req.params.id]
  );
  res.json({ success: true });
});

router.delete('/:id', requireAuth, requireAdmin, requireUnrestricted, async (req, res) => {
  await db.query('DELETE FROM customers WHERE id = $1', [req.params.id]);
  res.json({ success: true });
});

// Enable/disable or regenerate the public status-page token for a customer.
// Returns the current token + enabled flag so the UI can build the share URL.
router.post('/:id/status-page', requireAuth, requireAdmin, requireCustomer, async (req, res) => {
  const c = await db.queryOne('SELECT * FROM customers WHERE id = $1', [req.params.id]);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  const enabled = req.body.enabled ? 1 : 0;
  let token = c.status_token;
  // Mint a fresh token on first enable or explicit rotation (invalidates old links).
  if (req.body.regenerate || (enabled && !token)) token = randomUUID().replace(/-/g, '');
  await db.query('UPDATE customers SET status_enabled = $1, status_token = $2 WHERE id = $3', [enabled, token, c.id]);
  res.json({ status_enabled: enabled, status_token: token });
});

module.exports = router;
