export const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

export const fmtDate = (value, opts = { day: '2-digit', month: 'short', year: 'numeric' }) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN', opts);
};

export const toInputDate = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '');

export const FEE_TONE = { Paid: 'success', Partial: 'warning', Unpaid: 'warning', Overdue: 'danger', 'Not set': 'neutral' };

export const naturalSort = (a, b) =>
  String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });

// Uploaded files are served only to logged-in owners. <img> and <a href>
// cannot send the Authorization header, so the token rides on the URL.
export const fileUrl = (path) => {
  if (!path || typeof path !== 'string' || !path.startsWith('/uploads/')) return path || '';
  let token = '';
  try {
    token = localStorage.getItem('dms_token') || '';
  } catch {
    token = '';
  }
  return token ? `${path}?token=${encodeURIComponent(token)}` : path;
};
