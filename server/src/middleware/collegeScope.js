// Every admin action is scoped to its own college. Records without a collegeId
// are legacy MAIN records; a college-specific admin never sees another college.
export function collegeScope(req, res, next) {
  req.collegeId = req.user?.collegeId || 'MAIN';
  next();
}

export function collegeQuery(req) {
  const college = req.collegeId || 'MAIN';
  return college === 'MAIN' ? { $in: ['MAIN', ''] } : college;
}

export function sameCollege(req, recordCollegeId) {
  if (!req.collegeId || req.collegeId === 'MAIN') return true;
  return String(recordCollegeId || '') === req.collegeId;
}
