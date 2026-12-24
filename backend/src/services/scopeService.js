const db = require('../db');
const { ADMIN_EMAIL } = require('../auth');
const { isUnrestricted, canAccessCustomer, effectiveCustomerIds } = require('../lib/accessPolicy');

// Resolve a user's customer scope from the DB (not from the JWT), so changing an
// assignment takes effect on the next request instead of after a re-login.
// Returns null for unrestricted, or an array of allowed customer ids.
async function getScope(user) {
  if (!user || !user.id) return [];                                  // fail closed
  if (user.email && ADMIN_EMAIL && user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()) return null; // primary admin is never locked out
  const rows = await db.queryAll('SELECT customer_id FROM user_customers WHERE user_id = $1', [user.id]);
  if (!rows.length) return null;                                     // no assignment = full access (legacy behaviour)
  return rows.map(r => Number(r.customer_id));
}

// SQL fragment restricting a column to the user's scope.
// Returns { sql, params } where sql is '' when the user is unrestricted.
async function customerFilter(user, column = 's.customer_id', startIndex = 1) {
  const scope = await getScope(user);
  if (isUnrestricted(scope)) return { sql: '', params: [], scope };
  if (!scope.length) return { sql: ' AND FALSE', params: [], scope };
  return { sql: ` AND ${column} = ANY($${startIndex})`, params: [scope], scope };
}

async function canSeeCustomer(user, customerId) {
  return canAccessCustomer(await getScope(user), customerId);
}

// Guard for any per-server endpoint: resolves the server's customer and checks it.
async function canSeeServer(user, serverId) {
  const scope = await getScope(user);
  if (isUnrestricted(scope)) return true;
  const s = await db.queryOne('SELECT customer_id FROM servers WHERE id = $1', [serverId]);
  if (!s) return false;
  return canAccessCustomer(scope, s.customer_id);
}

// Guard for instance-wide settings and anything that grants power beyond one
// tenant: the notification/auto-ban config, event triggers, the deployer and
// agent scripts (they embed the fleet-wide registration key), and user
// management — a scoped admin who could hand out roles would otherwise be able
// to create an unrestricted admin and escalate out of their own scope.
function requireUnrestricted(req, res, next) {
  getScope(req.user)
    .then(scope => {
      if (isUnrestricted(scope)) return next();
      res.status(403).json({ error: 'Requires an administrator with access to all customers' });
    })
    .catch(() => res.status(403).json({ error: 'Requires an administrator with access to all customers' }));
}

// Express guard for routes shaped like /:serverId or /:id (server id).
function requireServerAccess(param = 'serverId') {
  return async (req, res, next) => {
    try {
      if (await canSeeServer(req.user, req.params[param])) return next();
      return res.status(403).json({ error: 'No access to this server' });
    } catch (err) {
      return res.status(403).json({ error: 'No access to this server' });
    }
  };
}

// A group can hold servers of several customers, so a scoped admin may change it
// only when every server in it is theirs.
async function canEditGroup(user, groupId) {
  const scope = await getScope(user);
  if (isUnrestricted(scope)) return true;
  const r = await db.queryOne(
    `SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE customer_id = ANY($2))::int AS mine
     FROM servers WHERE group_id = $1`, [groupId, scope]);
  return !!r && r.n > 0 && r.n === r.mine;
}

// May this user act on a whole scope (maintenance window, bulk action)?
async function canManageScope(user, type, id) {
  if (type === 'server') return canSeeServer(user, id);
  if (type === 'customer') return canSeeCustomer(user, id);
  if (type === 'group') return canEditGroup(user, id);
  return isUnrestricted(await getScope(user));
}

module.exports = {
  canEditGroup, canManageScope,
  getScope, customerFilter, canSeeCustomer, canSeeServer, requireServerAccess,
  requireUnrestricted, isUnrestricted, effectiveCustomerIds,
};
