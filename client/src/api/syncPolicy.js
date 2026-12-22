// Shared by the browser subscription registry and the server dispatcher.
// These are query dependencies, not new permissions; the existing GET route
// remains the authority for visibility.
export function domainsFor(url = '') {
  const path = url.split('?')[0].toLowerCase();
  const domains = new Set();
  const add = (...names) => names.forEach((name) => domains.add(name));
  if (/assignment/.test(path)) add('assignments', 'people', 'allocations');
  if (/material/.test(path)) add('materials', 'people', 'allocations');
  if (/attendance|correction/.test(path)) add('attendance', 'people', 'allocations');
  if (/mark|result|revaluation/.test(path)) add('results', 'people', 'allocations');
  if (/timetable/.test(path)) add('timetable', 'people', 'allocations');
  if (/allocation|allotment|shared-request/.test(path)) add('allocations', 'people');
  if (/fee|payment|receipt|account/.test(path)) add('finance');
  if (/exam|admit/.test(path)) add('exams', 'finance', 'people');
  if (/notification/.test(path)) add('notifications');
  if (/notice|announcement|event/.test(path)) add('communications');
  if (/request|complaint|leave|certificate/.test(path)) add('requests');
  if (/student|faculty|enrolment|profile|promotion/.test(path)) {
    // Only directory/profile routes have a broad people dependency.
    if (!domains.size || /profile|enrolment|promotion/.test(path)) add('people');
  }
  if (/course|subject|semester|academic|setup|department|school|batch|section|elective/.test(path)) add('academic');
  if (/permission|role|delegation|authority|escalation|handover|acting-assignment|\/users|\/auth\//.test(path)) add('access');
  if (/library|hostel|transport|placement|project|service/.test(path)) add('services');
  if (/dashboard|overview|actionable|audit|report/.test(path)) add('*');
  if (!domains.size) add('*');
  return [...domains];
}

export function affectedQuery(query, mutation) {
  // A query can depend on several domains, but a write changes its primary
  // domain. Assignment writes must not masquerade as enrolment changes.
  if (/^\/api\/(?:admin\/)?acting-assignments(?:\/|\?|$)/i.test(mutation)) return true;
  const changes = domainsFor(mutation).slice(0, 1);
  const reads = domainsFor(query);
  // Permission / enrolment changes can alter the authorization of any view.
  if (changes.some((d) => ['access', 'people', 'academic', '*'].includes(d))) return true;
  if (reads.includes('*') || reads.includes('notifications')) return true;
  return reads.some((d) => changes.includes(d));
}

export function subscribable(url) {
  if (url === '/api/auth/me') return true;
  return typeof url === 'string' && url.length <= 2048
    && /^\/api\/[a-zA-Z0-9/_?=&.%:+,-]+$/.test(url)
    && !/%2f|%5c|%2e|\.\.|\/auth\/|\/health|\/pdf|\/print|\/export|\/download|\/attachment/i.test(url);
}
