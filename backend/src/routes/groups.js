const express = require('express');
const { requireAuth, requireAdmin, requireApproved } = require('../middleware/authMiddleware');
const { customerFilter, canEditGroup } = require('../services/scopeService');
const db = require('../db');

const router = express.Router();

router.get('/', requireAuth, requireApproved, async (req, res) => {
  const scoped = await customerFilter(req.user, 's.customer_id', 1);
  const groups = await db.queryAll(
    `SELECT g.*, COUNT(s.id)::int as server_count
     FROM server_groups g
     LEFT JOIN servers s ON s.group_id = g.id ${scoped.sql ? 'AND' + scoped.sql.replace(/^ AND/, '') : ''}
     GROUP BY g.id
     ${scoped.sql ? 'HAVING COUNT(s.id) > 0' : ''}
     ORDER BY g.name`,
    scoped.params
  );
  res.json(groups);
});

router.post('/', requireAuth, requireAdmin, async (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  const result = await db.query(
    'INSERT INTO server_groups (name, description) VALUES ($1, $2) RETURNING id',
    [name, description || '']
  );
  res.json({ id: result.rows[0].id, name, description });
});

router.put('/:id', requireAuth, requireAdmin, async (req, res) => {
  const { name, description, cpu_threshold, memory_threshold, disk_threshold } = req.body;
  const group = await db.queryOne('SELECT * FROM server_groups WHERE id = $1', [req.params.id]);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  if (!(await canEditGroup(req.user, group.id))) return res.status(403).json({ error: 'No access to this group' });
  const toThresh = (v, def) => v === undefined ? def : (v === '' || v === null ? null : (parseInt(v) || null));
  await db.query(
    `UPDATE server_groups SET name = $1, description = $2,
       cpu_threshold = $3, memory_threshold = $4, disk_threshold = $5 WHERE id = $6`,
    [name || group.name, description !== undefined ? description : group.description,
     toThresh(cpu_threshold, group.cpu_threshold), toThresh(memory_threshold, group.memory_threshold),
     toThresh(disk_threshold, group.disk_threshold), req.params.id]
  );
  res.json({ success: true });
});

router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  if (!(await canEditGroup(req.user, req.params.id))) return res.status(403).json({ error: 'No access to this group' });
  await db.query('DELETE FROM server_groups WHERE id = $1', [req.params.id]);
  res.json({ success: true });
});

module.exports = router;
