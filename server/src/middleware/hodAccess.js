import HodPermission from '../models/HodPermission.js';

// Configurable authority: view / assign / approve / publish / export.
// University final results, payroll, fee refunds and role management are
// always denied to HOD unless a separate college authority enables them,
// and this middleware never grants those by default.
const RESTRICTED = ['finalResult', 'payroll', 'feeRefund', 'roleManagement'];

export function requireHodPermission(...actions) {
  return async (req, res, next) => {
    // An acting HOD may hold the faculty login role while using the granted
    // (and still live) HOD role; requireRole already verified that authority.
    const acting = req.actingRole || req.user?.role;
    if (acting !== 'hod' && req.user?.role !== 'hod') {
      return res.status(403).json({ message: 'HOD access required' });
    }
    const doc = await HodPermission.findOne({ departmentId: req.user.departmentId }).lean();
    const settings = doc || {};
    req.hodPermissions = settings;

    for (const action of actions) {
      if (RESTRICTED.includes(action)) {
        return res.status(403).json({ message: `${action} is under separate college authority` });
      }
      if (settings[action] === false) {
        return res.status(403).json({ message: `You do not have ${action} permission` });
      }
    }
    next();
  };
}

export const inDepartment = (value, departmentId) =>
  Boolean(departmentId) && String(value || '') === String(departmentId);
