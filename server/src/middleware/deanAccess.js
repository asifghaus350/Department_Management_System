import DeanPermission from '../models/DeanPermission.js';

const RESTRICTED = ['finalResult'];

export function requireDeanPermission(...actions) {
  return async (req, res, next) => {
    if (req.user?.role !== 'dean') {
      return res.status(403).json({ message: 'Dean access required' });
    }
    const doc = await DeanPermission.findOne({ schoolId: req.user.schoolId }).lean();
    const settings = doc || {};
    req.deanPermissions = settings;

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

export function inSchool(value, schoolId) {
  return Boolean(schoolId) && String(value || '') === String(schoolId);
}
