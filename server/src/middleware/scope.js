// HODs only see data belonging to their department (stored as courseId).
export function applyScope(req, res, next) {
  const role = req.actingRole || req.user?.role;
  const departmentId = req.authority?.departmentId || req.user?.departmentId;
  req.scopeFilter = role === 'hod' ? { courseId: departmentId } : {};
  next();
}
