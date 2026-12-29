// Where each role's portal lives. Most roles use /<role>, but the Exam Cell
// portal is /exam-cell, so `/${role}` must not be built by hand.
export const ROLE_HOME = {
  admin: '/admin',
  student: '/student',
  faculty: '/faculty',
  hod: '/hod',
  dean: '/dean',
  examCell: '/exam-cell'
};

export const homeFor = (role) => ROLE_HOME[role] || `/${role || ''}`;

// A page to return to after signing in. Only a path inside the signed-in
// role's own portal is accepted, so a link can never send the user to another
// role's pages or to another site.
export function safeReturnPath(target, home) {
  if (typeof target !== 'string' || !home || home === '/') return '';
  if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) return '';
  const rest = target.slice(home.length);
  if (!target.startsWith(home) || !(rest === '' || /^[/?#]/.test(rest))) return '';
  return target;
}
