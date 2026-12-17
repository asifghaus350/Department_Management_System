// Service actions must run under a designated service role, not merely because
// the login happens to be a College Admin. The acting role is recorded in audit.
export function requireDesignated(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });
    const mine = (req.user.roles?.length ? req.user.roles : [{ role: req.user.role }]).map((entry) => entry.role);
    const matched = roles.find((role) => mine.includes(role));
    if (!matched) {
      if (roles.some((role) => req.removedRoles?.includes(role))) {
        return res.status(403).json({ message: 'Your role assignment has expired or been revoked' });
      }
      return res.status(403).json({
        message: `This action requires an authorised ${roles.join(' / ')} role; College Admin alone is not enough`
      });
    }
    req.actingRole = matched;
    req.user.role = matched;
    next();
  };
}
