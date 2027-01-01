// Shared by the browser subscription registry and the server dispatcher.
// These are query dependencies, not new permissions; the existing GET route
// remains the authority for visibility and authorization.

const WILDCARD = /\/(?:dashboard|overview|actionable|audit)(?:\/|\?|$)/i;

// Domains whose writes can create or change Notification records. Assignment
// CRUD does not notify, so notification bells are not re-checked for it.
const NOTIFY_DOMAINS = new Set([
  'notifications', 'access', 'escalations', 'requests', 'allocations',
  'timetable', 'electives', 'attendance', 'results', 'finance', 'exams',
  'materials', 'services', 'communications', 'people', 'academic', '*'
]);

const BROAD_PRIMARY = new Set(['access', 'people', 'academic', '*']);

function urlPath(url = '') {
  return String(url || '').split('#')[0].split('?')[0].toLowerCase();
}

function addAll(target, ...names) {
  names.forEach((name) => target.add(name));
}

const isExamCorrection = (path) =>
  /\/exam-cell\/corrections|\/student\/exams?(?:\/|\?|$).*correction/.test(path);

export function domainsFor(url = '') {
  const path = urlPath(url);
  const domains = new Set();
  const add = (...names) => addAll(domains, ...names);

  // Aggregated read models depend on every domain. The response hash still
  // prevents a browser from refetching when an unrelated write did not alter it.
  if (WILDCARD.test(path)) return ['*'];
  if (/\/reports?(?:\/|\?|$)/.test(path)) {
    add('people', 'academic', 'attendance', 'results', 'finance', 'timetable', 'allocations', 'access', 'requests', 'workload', 'audit');
  }
  // Step 04.7 academic reporting, workload and audit views.
  if (/\/step047\//.test(path)) {
    add('attendance', 'timetable', 'allocations', 'people', 'academic', 'workload', 'audit', 'notifications');
  }

  // Specific compound routes first so their primary dependencies are clear.
  if (/\/student\/subjects(?:\/|\?|$)/.test(path)) add('academic', 'allocations', 'timetable', 'electives', 'people');
  if (/\/dean\/timetable-oversight/.test(path)) add('timetable', 'allocations', 'people', 'academic', 'access', 'escalations', 'results');
  if (/\/dean\/(?:departments|academics)(?:\/|$)/.test(path)) {
    add('people', 'academic', 'allocations', 'results', 'timetable', 'access', 'escalations');
  }
  if (/\/dean\/(?:requests|bookings|shared-requests|notices|results)(?:\/|$)/.test(path)) {
    add('requests', 'allocations', 'people', 'academic', 'timetable', 'services', 'results', 'communications');
  }
  if (/\/authority\/handover|\/authority\/audit/.test(path)) add('access', 'escalations');

  if (/timetable/.test(path)) add('timetable', 'allocations', 'people', 'academic', 'electives');
  if (/elective/.test(path)) add('electives', 'timetable', 'allocations', 'people', 'academic');
  if (/allocation|allotment|shared-request|workload/.test(path)) {
    add('allocations', 'timetable', 'people', 'academic');
  }
  if (/assignment/.test(path)) add('assignments', 'allocations', 'people', 'academic');
  if (/material/.test(path)) add('materials', 'allocations', 'people', 'academic');
  if (/attendance/.test(path) || (/correction/.test(path) && !isExamCorrection(path))) {
    add('attendance', 'allocations', 'people', 'timetable');
  }
  if (/mark|result|revaluation/.test(path)) add('results', 'allocations', 'people', 'academic');
  if (/fee|payment|receipt|account/.test(path)) add('finance', 'people', 'academic');
  if (/exam|admit/.test(path)) add('exams', 'results', 'finance', 'people', 'academic');
  if (/notification/.test(path)) add('notifications');
  if (/notice|announcement|event/.test(path)) add('communications', 'academic', 'people');
  if (/feedback/.test(path)) add('feedback', 'people', 'allocations', 'academic');
  if (/library|hostel|transport|placement|project|\/services(?:\/|\?|$)/.test(path)) {
    add('services', 'requests', 'people');
  }
  if (/certificate/.test(path)) add('requests', 'services', 'people', 'academic');
  if (/request|complaint|leave|\/support(?:\/|\?|$)/.test(path)) add('requests', 'people', 'academic');
  if (/profile|enrolment|promotion/.test(path)) add('people', 'academic', 'access');
  if (/\/students(?:\/|\?|$)|\/faculty(?:\/|\?|$)|\/hods(?:\/|\?|$)|\/deans(?:\/|\?|$)|\/exam-cells(?:\/|\?|$)|\/management(?:\/|\?|$)|\/people(?:\/|\?|$)/.test(path)) {
    add('people', 'allocations', 'academic', 'access');
  }
  if (isExamCorrection(path) || /\/document-complaint/.test(path)) {
    add('exams', 'requests');
  }
  // X17: student pages that show the outcome of another office's decision.
  // My Requests lists every request kind, so each deciding office's write
  // refreshes it.
  if (/\/student\/requests(?:\/|\?|$)/.test(path)) {
    add('electives', 'results', 'finance', 'exams', 'services', 'attendance');
  }
  // Support rows include marks reviews, fee complaints and admit corrections.
  if (/\/support(?:\/|\?|$)/.test(path)) add('results', 'finance', 'exams');
  // Admit eligibility depends on attendance; papers on approved electives; a
  // support-desk decision can settle an admit-card correction.
  if (/\/student\/(?:exams?|exam-options)(?:\/|\?|$)/.test(path)) add('attendance', 'electives', 'requests');
  // A decided profile request or support-desk decision changes the profile.
  if (/\/profile(?:\/|\?|$)/.test(path)) add('requests');
  // A support-desk decision can add a fee adjustment.
  if (/\/fees\/me(?:\/|\?|$)/.test(path)) add('requests');
  // Certificates need no dues, so a verified payment changes them.
  if (/certificate/.test(path)) add('finance');
  if (/escalation/.test(path)) add('escalations', 'access', 'timetable', 'allocations', 'people');
  if (/course|subject|semester|academic|setup|department|school|batch|section|room|class-list/.test(path)) {
    add('academic', 'people');
  }
  if (/permission|role|delegation|authority|handover|acting-assignment|\/users(?:\/|\?|$)|\/auth\/|approval-rules|hod-change/.test(path)) {
    add('access');
  }
  if (!domains.size) add('*');
  return [...domains];
}

/**
 * The domain(s) a write actually changes. A route's first matching domain is
 * its primary domain; a few workflows also change a companion view (for
 * example attendance corrections also update request lists).
 */
export function mutationDomains(url = '') {
  const path = urlPath(url);
  const primary = primaryDomain(path);
  const domains = new Set([primary]);

  if (/timetable/.test(path)) addAll(domains, 'timetable', 'allocations', 'workload');
  if (/elective/.test(path)) domains.add('electives');
  if ((/attendance/.test(path) || /correction/.test(path)) && !isExamCorrection(path)) {
    addAll(domains, 'attendance', 'requests', 'workload');
  }
  if (/allocation|allotment|shared-request/.test(path)) domains.add('workload');
  if (isExamCorrection(path)) addAll(domains, 'exams', 'requests');
  if (/shared-request/.test(path)) addAll(domains, 'allocations', 'requests');
  if (/\/dean\/notices/.test(path) || /announcement/.test(path) || /\/events(?:\/|$)/.test(path)) {
    domains.add('communications');
  }
  if (/\/dean\/results/.test(path)) domains.add('results');
  // Set.add takes one value: add both domains.
  if (/\/document-complaint/.test(path)) addAll(domains, 'exams', 'requests');
  if (/\/dean\/requests/.test(path)) domains.add('requests');
  if (/\/dean\/bookings/.test(path)) addAll(domains, 'requests', 'services');
  if (/leave|certificate|profile-requests|complaint|\/requests\//.test(path)) domains.add('requests');
  if (/fee|payment|receipt|account/.test(path)) domains.add('finance');
  if (/support/.test(path)) addAll(domains, 'requests', 'communications');
  if (/notification/.test(path)) domains.add('notifications');
  return domains;
}

export function primaryDomain(url = '') {
  const path = urlPath(url);
  if (/acting-assignment|\/auth\/|\/authority\/|permission|role|delegation|\/users(?:\/|$)|approval-rules|hod-change|\/hods(?:\/|$)|\/deans(?:\/|$)|\/exam-cells(?:\/|$)/.test(path)) {
    return 'access';
  }
  if (/escalation/.test(path)) return 'escalations';
  if (/notification/.test(path)) return 'notifications';
  if (/elective/.test(path)) return 'electives';
  if (/timetable/.test(path)) return 'timetable';
  if (/allocation|allotment|shared-request|workload/.test(path)) return 'allocations';
  if (isExamCorrection(path)) return 'exams';
  if (/attendance|correction/.test(path)) return 'attendance';
  if (/mark|result|revaluation/.test(path)) return 'results';
  if (/fee|payment|receipt|account/.test(path)) return 'finance';
  if (/exam|admit/.test(path)) return 'exams';
  if (/assignment/.test(path)) return 'assignments';
  if (/material/.test(path)) return 'materials';
  if (/feedback/.test(path)) return 'feedback';
  if (/library|hostel|transport|placement|project|\/services(?:\/|$)/.test(path)) return 'services';
  if (/support|request|complaint|leave|certificate|booking/.test(path)) return 'requests';
  if (/\/document-complaint/.test(path)) return 'requests';
  if (/notice|announcement|event/.test(path)) return 'communications';
  if (/profile|enrolment|promotion|\/students(?:\/|$)|\/faculty(?:\/|$)|\/people(?:\/|$)/.test(path)) return 'people';
  if (/course|subject|semester|academic|setup|department|school|batch|section|room|class-list|management/.test(path)) {
    return 'academic';
  }
  return '*';
}

export function affectedQuery(query, mutation) {
  const mutationUrl = String(mutation || '');
  const queryUrl = String(query || '');
  // Acting authority changes can affect the resolved role/scope of every view.
  if (/^\/api\/(?:admin\/)?acting-assignments(?:\/|\?|$)/i.test(mutationUrl)) return true;

  const mutationSet = mutationDomains(mutationUrl);
  const primary = primaryDomain(urlPath(mutationUrl));
  const reads = domainsFor(queryUrl);

  // Permission, enrolment / section, academic setup and authority changes can
  // alter the authorization or visibility of any subscribed view.
  if (BROAD_PRIMARY.has(primary)) return true;
  if (reads.includes('*')) return true;
  if (reads.includes('notifications')) {
    return [...mutationSet].some((domain) => NOTIFY_DOMAINS.has(domain));
  }
  return reads.some((domain) => mutationSet.has(domain));
}

export function subscribable(url) {
  if (url === '/api/auth/me') return true;
  return typeof url === 'string' && url.length <= 2048
    && /^\/api\/[a-zA-Z0-9/_?=&.%:+,-]+$/.test(url)
    && !/%2f|%5c|%2e|\.\.|\/auth\/|\/health|\/pdf|\/print|\/export|\/download|\/attachment/i.test(url);
}
