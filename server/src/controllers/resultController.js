import ResultScheme from '../models/ResultScheme.js';
import Marks from '../models/Marks.js';
import MarkSheet from '../models/MarkSheet.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import FacultySubject from '../models/FacultySubject.js';
import ResultPublication from '../models/ResultPublication.js';
import RevaluationRequest from '../models/RevaluationRequest.js';
import Notification from '../models/Notification.js';
import { defaultScheme, evaluateEntry, gpa, gradeFor, GRADE_SCALE } from '../utils/grades.js';
import { buildPdf, pdfFilename } from '../utils/pdf.js';
import { setupSnapshotFor, recordAuthority } from '../utils/authority.js';
import { marksAuthority, activeAllocations } from '../services/teachingScope.js';
import { resolveRecipients } from '../services/assignmentScope.js';
import { getSettings } from '../utils/settings.js';
import { loadStudent, studentSemesters } from './studentPortalController.js';
import { sendError } from '../utils/crud.js';
import { emitSync } from '../realtime/index.js';
import { storePublication } from '../services/resultPublication.js';
import ExamSession from '../models/ExamSession.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import {
  DEFAULT_COLLEGE, academicCollegeFor, assertAcademicCollege, collegeIdQuery,
  collegeSemesterIds, resolveCollegeId, sameCollege
} from '../middleware/collegeScope.js';

// Faculty marks authority can come from a legacy FacultySubject row whose
// courseId links to the subject's college, even when the faculty account itself
// predates collegeId (and therefore defaults to MAIN). Preserve that legacy
// grant without letting a non-MAIN caller or an admin bypass college isolation.
async function assertMarksSubjectCollege(req, subjectId, authority) {
  const college = await academicCollegeFor('subject', subjectId);
  if (college !== null && sameCollege(req, college)) return college;
  if (authority.source === 'FacultySubject (legacy)'
      && resolveCollegeId(req.collegeId ?? req.user?.collegeId) === DEFAULT_COLLEGE) {
    const legacy = await FacultySubject.findOne({ facultyId: req.user.identifier, subjectId }).lean();
    const grantCollege = legacy?.courseId ? await academicCollegeFor('course', legacy.courseId) : null;
    if (college !== null && grantCollege && sameCollege({ collegeId: college }, grantCollege)) return college;
  }
  throw Object.assign(new Error('Subject not found'), { status: 404 });
}

async function schemeFor(semesterId) {
  return (await ResultScheme.findOne({ semesterId }).lean()) || defaultScheme(semesterId);
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'part';

const asObject = (value) => (value instanceof Map ? Object.fromEntries(value) : (value || {}));

// --- Defensive normalisers -------------------------------------------------
// Persisted results can come from several schema generations. A Mongoose Map,
// a plain object, an array of {key,...} rows, or nothing at all are all valid
// shapes we have actually stored. These helpers ALWAYS return a predictable
// type so a renderer can never call .map() on an object again.
export const asArray = (value) => {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (value instanceof Map) {
    return [...value.entries()].map(([key, v]) => ({
      key,
      ...(v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v })
    }));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([key, v]) => ({
      key,
      ...(v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v })
    }));
  }
  return [];
};

const entriesOf = (value) => {
  if (value instanceof Map) return Object.fromEntries(value);
  if (Array.isArray(value)) {
    return Object.fromEntries(value.filter(Boolean).map((row) => [
      String(row.key ?? row.name ?? ''),
      row.score ?? row.value ?? row
    ]));
  }
  return value && typeof value === 'object' ? value : {};
};

const numeric = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

// A subject row's own component scores (never the per-student snapshot, which
// can contain a different subject's marks).
const publishedMapForRow = (row, pattern) => {
  const part = asArray(row?.parts).find((p) => pattern.test(String(p?.key || '')));
  if (!part) return null;
  const raw = part.score ?? part.value;
  return numeric(raw && typeof raw === 'object' ? (raw.score ?? raw.value) : raw);
};

// Component definitions for the table header: [{key, name, max}, ...]
export const componentDefs = (scheme) => asArray(scheme?.components)
  .filter((c) => c && c.name)
  .map((c) => ({
    key: String(c.key || slug(String(c.name))),
    name: String(c.name),
    max: numeric(c.max) ?? 0
  }));

// Internal marks are entered on the faculty mark sheet (one Marks document per
// subject with `entries[].scores`). The exam-cell flow keeps one Marks document
// per student. Read both so the 24/30 entered by faculty is never lost.
export async function internalForStudent(rollno, subjectId, semesterId, scheme, sessionId) {
  const own = await Marks.findOne({ rollno, subjectId, semesterId, examType: 'Final',
    ...(sessionId ? { session: sessionId } : {}) }).lean();
  const stored = entriesOf(own?.internal);
  if (Object.keys(stored).length) {
    const scores = {};
    Object.entries(stored).forEach(([key, value]) => {
      const n = numeric(value);
      if (n !== null) scores[key] = n; // 0 is a valid score
    });
    return { scores, total: Object.values(scores).reduce((n, v) => n + v, 0) };
  }
  const sheet = await MarkSheet.findOne({ subjectId, semesterId, 'entries.rollno': rollno }).lean();
  const entry = (sheet?.entries || []).find((e) => e.rollno === rollno);
  const all = entriesOf(entry?.scores);
  const scores = {};
  (scheme.components || []).forEach((c) => {
    if (!/external|end|final/i.test(c.key) && all[c.key] !== undefined && all[c.key] !== null && all[c.key] !== '') {
      const n = numeric(all[c.key]);
      if (n !== null) scores[c.key] = n;
    }
  });
  return { scores, total: Object.values(scores).reduce((n, v) => n + v, 0) };
}

/* ---------------- Scheme + publishing (admin) ---------------- */

/* GET /api/results/scheme/:semesterId */
export async function getScheme(req, res) {
  try {
    await assertAcademicCollege(req, 'semester', req.params.semesterId, 'Semester');
    res.json({ ...(await schemeFor(req.params.semesterId)), gradeScale: GRADE_SCALE });
  } catch (error) {
    sendError(res, error, 'Could not load scheme');
  }
}

/* PUT /api/results/scheme/:semesterId */
export async function saveScheme(req, res) {
  try {
    const { semesterId } = req.params;
    await assertAcademicCollege(req, 'semester', semesterId, 'Semester');
    const seen = new Set();
    const components = (req.body.components || [])
      .map((c) => ({ key: c.key || slug(c.name), name: String(c.name || '').trim(), max: Number(c.max) || 0 }))
      .filter((c) => c.name && c.max > 0)
      .map((c) => {
        let key = c.key;
        while (seen.has(key)) key = `${key}-2`;
        seen.add(key);
        return { ...c, key };
      });
    if (!components.length) return res.status(400).json({ message: 'Add at least one marks component' });
    const passPercent = Math.min(100, Math.max(0, Number(req.body.passPercent ?? 40)));
    const doc = await ResultScheme.findOneAndUpdate(
      { semesterId },
      { $set: { components, passPercent } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save scheme');
  }
}

/* GET /api/results/overview?semesterId= — which subjects have marks, who is pending */
export async function resultOverview(req, res) {
  try {
    const { semesterId } = req.query;
    if (!semesterId) return res.status(400).json({ message: 'semesterId is required' });
    const college = await assertAcademicCollege(req, 'semester', semesterId, 'Semester');
    const [scheme, subjects, studentCount, sheets] = await Promise.all([
      schemeFor(semesterId),
      Subject.find({ semesterId }).sort({ subjectId: 1 }).lean(),
      Student.countDocuments({ semesterId, collegeId: collegeIdQuery(college) }),
      MarkSheet.find({ semesterId }).lean()
    ]);
    const allotments = await FacultySubject.find({ subjectId: { $in: subjects.map((s) => s.subjectId) } }).lean();
    const faculty = await Faculty.find({ facultyId: { $in: allotments.map((a) => a.facultyId) }, collegeId: collegeIdQuery(college) })
      .select('facultyId name -_id').lean();
    const fName = Object.fromEntries(faculty.map((f) => [f.facultyId, f.name]));
    const sheetMap = Object.fromEntries(sheets.map((s) => [s.subjectId, s]));

    const rows = subjects.map((s) => {
      const sheet = sheetMap[s.subjectId];
      const evaluated = (sheet?.entries || []).map((e) => evaluateEntry(e, scheme));
      return {
        subjectId: s.subjectId,
        name: s.name,
        credits: s.credits || 0,
        faculty: allotments.filter((a) => a.subjectId === s.subjectId).map((a) => fName[a.facultyId] || a.facultyId),
        status: sheet ? sheet.status : 'Not started',
        entered: evaluated.filter((e) => e.complete || e.absent).length,
        failed: evaluated.filter((e) => (e.complete || e.absent) && !e.pass).length,
        submittedAt: sheet?.submittedAt || null
      };
    });
    res.json({
      scheme,
      studentCount,
      subjects: rows,
      ready: rows.length > 0 && rows.every((r) => r.status === 'Submitted')
    });
  } catch (error) {
    sendError(res, error, 'Could not load result overview');
  }
}

/* POST /api/results/publish/:semesterId { published: true|false } */
export async function publishResults(req, res) {
  try {
    const { semesterId } = req.params;
    const college = await assertAcademicCollege(req, 'semester', semesterId, 'Semester');
    const published = req.body.published !== false;
    const base = await schemeFor(semesterId);
    const doc = await ResultScheme.findOneAndUpdate(
      { semesterId },
      {
        $set: {
          components: base.components,
          passPercent: base.passPercent,
          published,
          publishedAt: published ? new Date() : null
        }
      },
      { new: true, upsert: true }
    ).lean();
    await ResultPublication.updateOne({ semesterId }, { $set: { published } });
    const students = published
      ? await Student.find({ semesterId, collegeId: collegeIdQuery(college) }).select('rollno collegeId -_id').lean()
      : [];
    if (published && !base.published) {
      // Notify every student of the semester; the link opens the exact result.
      if (students.length) {
        await Notification.insertMany(students.map((s) => ({
          title: 'Result published',
          message: `Your result for ${semesterId} has been published. View your marks and grade card.`,
          audience: 'student',
          recipient: s.rollno,
          category: 'result',
          link: `/student/results?semesterId=${encodeURIComponent(semesterId)}`,
          recordId: semesterId,
          collegeId: s.collegeId || college,
          createdBy: req.user.identifier
        })));
      }
    }
    emitSync(published ? 'result.published' : 'result.updated', {
      users: students.map((s) => s.rollno),
      roles: ['hod', 'dean', 'admin', 'examCell']
    }, { resourceId: semesterId, version: Date.now() });
    await recordAuthority(req, {
      action: published ? 'publish-results' : 'unpublish-results',
      entityType: 'ResultScheme', entityId: semesterId,
      decisionBy: req.body.approvedBy || req.user.identifier,
      fromStatus: published ? 'Unpublished' : 'Published',
      toStatus: published ? 'Published' : 'Unpublished'
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update publishing');
  }
}

/* ---------------- Marks entry (faculty, admin) ---------------- */

/* async function canEdit(user, subjectId) */
export async function canEdit(user, subjectId, opts = {}) {
  const authority = await marksAuthority(user, subjectId, opts);
  return authority.allowed;
}

/* GET /api/marks/subjects — every effective approved allocation with marks authority */
export async function facultyMarkSubjects(req, res) {
  try {
    let allocations = await activeAllocations(req.user.identifier, {
      collegeId: resolveCollegeId(req.collegeId ?? req.user?.collegeId)
    });
    let legacy = false;
    if (!allocations.length) {
      const rows = await FacultySubject.find({ facultyId: req.user.identifier }).lean();
      allocations = rows.map((row) => ({
        subjectId: row.subjectId, semesterId: row.semesterId || '', courseId: row.courseId || '',
        section: '', labGroup: '', batch: '', status: 'Approved', source: 'FacultySubject (legacy)'
      }));
      legacy = true;
    }
    const semesterIds = await collegeSemesterIds(req);
    const ids = [...new Set(allocations.map((a) => a.subjectId))];
    const [subjects, sheets, semesters, schemes] = await Promise.all([
      Subject.find({ subjectId: { $in: ids }, semesterId: { $in: semesterIds } }).lean(),
      MarkSheet.find({ subjectId: { $in: ids }, semesterId: { $in: semesterIds } }).lean(),
      Semester.find({ semesterId: { $in: semesterIds } }).select('semesterId name courseId session -_id').lean(),
      ResultScheme.find({ semesterId: { $in: semesterIds } }).lean()
    ]);
    const subjectMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    const semMap = Object.fromEntries(semesters.map((s) => [s.semesterId, s]));
    const schemeMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s]));
    const contexts = new Map();
    for (const allocation of allocations) {
      const key = [allocation.subjectId, allocation.semesterId, allocation.section || '',
        allocation.labGroup || '', allocation.batch || '', String(allocation._id || '')].join('|');
      if (contexts.has(key)) continue;
      const subject = subjectMap[allocation.subjectId];
      if (!subject) continue;
      const semester = semMap[allocation.semesterId] || {};
      const scheme = schemeMap[allocation.semesterId];
      const internalMax = scheme?.components?.filter((c) => !/external|end|final/i.test(c.key))
        .reduce((n, c) => n + c.max, 0) || 0;
      const sheet = sheets.find((s) => s.subjectId === subject.subjectId
        && (allocationIdMatch(s, allocation) || contextMatch(s, allocation)));
      contexts.set(key, {
        subjectId: subject.subjectId,
        subjectCode: subject.subjectId,
        name: subject.name,
        type: subject.type || 'Theory',
        semesterId: allocation.semesterId || subject.semesterId,
        semesterName: semester.name || allocation.semesterId,
        courseId: allocation.courseId || semester.courseId || '',
        programme: semester.courseId || allocation.courseId || '',
        academicYear: semester.session || '',
        batch: allocation.batch || '',
        section: allocation.section || '',
        labGroup: allocation.labGroup || '',
        allocationId: allocation._id ? String(allocation._id) : '',
        allocationType: allocation.sourceRequestId ? 'Shared Faculty' : (legacy ? 'Legacy allotment' : 'Regular'),
        allocationStatus: allocation.status || 'Approved',
        approvedBy: allocation.approvedBy || '',
        sourceRequestId: allocation.sourceRequestId ? String(allocation.sourceRequestId) : '',
        internalMax,
        components: scheme?.components || [],
        schemeConfigured: Boolean(scheme?.components?.length),
        schemeMessage: scheme?.components?.length ? '' : 'Result scheme is not configured for this semester.',
        status: sheet?.status || 'Not started',
        submissionStatus: sheet?.status || 'Not started',
        marksDeadline: scheme?.marksDeadline || null,
        windowClosed: Boolean(scheme?.marksWindowClosed || (scheme?.marksDeadline && new Date(scheme.marksDeadline) < new Date())),
        published: Boolean(scheme?.published)
      });
    }
    res.json([...contexts.values()]);
  } catch (error) {
    sendError(res, error, 'Could not load subjects');
  }
}

const allocationIdMatch = (sheet, allocation) => allocation._id
  && sheet.allocationId && String(sheet.allocationId) === String(allocation._id);
const contextMatch = (sheet, allocation) => sheet.subjectId === allocation.subjectId
  && (sheet.section || '') === (allocation.section || '')
  && (sheet.labGroup || '') === (allocation.labGroup || '')
  && (sheet.batch || '') === (allocation.batch || '');

/* GET /api/marks/:subjectId */
const hasExternalAuthority = (user) => user.role === 'admin';

const contextOpts = (req) => ({
  allocationId: req.query.allocationId || req.body?.allocationId || '',
  section: req.query.section || req.body?.section || '',
  labGroup: req.query.labGroup || req.body?.labGroup || '',
  batch: req.query.batch || req.body?.batch || ''
});

const sheetForContext = (allocation, opts) => (allocation?._id
  ? { allocationId: String(allocation._id) }
  : {
    subjectId: allocation.subjectId,
    section: opts.section || '', labGroup: opts.labGroup || '', batch: opts.batch || ''
  });

async function rosterFor(user, subject, authority, opts, college) {
  if (authority.allocation) {
    const resolved = await resolveRecipients({
      facultyId: user.identifier, subjectId: subject.subjectId,
      semesterId: subject.semesterId, collegeId: college,
      section: authority.allocation.section || opts.section,
      labGroup: authority.allocation.labGroup || opts.labGroup,
      batch: authority.allocation.batch || opts.batch,
      isElective: subject.type === 'Elective', electiveGroup: subject.electiveGroup || ''
    });
    if (!resolved.error) return resolved.students;
  }
  const query = { semesterId: subject.semesterId, collegeId: collegeIdQuery(college) };
  if (opts.section) query.section = opts.section;
  if (opts.labGroup) query.labGroup = opts.labGroup;
  return Student.find(query).select('rollno name enroll section labGroup -_id').sort({ rollno: 1 }).lean();
}

export async function getMarkSheet(req, res) {
  try {
    const { subjectId } = req.params;
    const opts = contextOpts(req);
    const authority = await marksAuthority(req.user, subjectId, {
      ...opts, collegeId: resolveCollegeId(req.collegeId ?? req.user?.collegeId)
    });
    if (!authority.allowed) return res.status(403).json({ message: authority.reason || 'This subject is not allotted to you' });
    const college = await assertMarksSubjectCollege(req, subjectId, authority);
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const allocation = authority.allocation || null;
    const [scheme, sheet] = await Promise.all([
      schemeFor(subject.semesterId),
      MarkSheet.findOne(sheetForContext(allocation || { subjectId }, opts)).lean()
        || MarkSheet.findOne({ subjectId }).lean()
    ]);
    const students = await rosterFor(req.user, subject, authority, opts, college);
    const byRoll = Object.fromEntries((sheet?.entries || []).map((e) => [e.rollno, e]));
    const status = sheet?.status || 'Not started';
    const windowClosed = Boolean(scheme.marksWindowClosed || (scheme.marksDeadline && new Date(scheme.marksDeadline) < new Date()));
    res.json({
      subject,
      scheme,
      status,
      revision: sheet?.__v ?? 0,
      allocation: allocation && {
        allocationId: String(allocation._id), section: allocation.section || '',
        labGroup: allocation.labGroup || '', batch: allocation.batch || '',
        courseId: allocation.courseId || '', sourceRequestId: allocation.sourceRequestId || '',
        approvedBy: allocation.approvedBy || ''
      },
      windowClosed,
      locked: req.user.role !== 'admin' && (status === 'Submitted' || scheme.published || windowClosed),
      students: students.map((st) => {
        const entry = byRoll[st.rollno] || { scores: {}, absent: false };
        return { ...st, scores: entry.scores || {}, absent: Boolean(entry.absent), result: evaluateEntry(entry, scheme) };
      })
    });
  } catch (error) {
    sendError(res, error, 'Could not load marks');
  }
}

/* PUT /api/marks/:subjectId { entries: [{rollno, scores, absent}], submit } */
export async function saveMarkSheet(req, res) {
  try {
    const { subjectId } = req.params;
    const opts = contextOpts(req);
    const authority = await marksAuthority(req.user, subjectId, {
      ...opts, collegeId: resolveCollegeId(req.collegeId ?? req.user?.collegeId)
    });
    if (!authority.allowed) return res.status(403).json({ message: authority.reason || 'This subject is not allotted to you' });
    const college = await assertMarksSubjectCollege(req, subjectId, authority);
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const scheme = await schemeFor(subject.semesterId);
    if (!scheme.components?.length) return res.status(400).json({ message: 'Result scheme is not configured for this semester.' });
    if (scheme.marksWindowClosed || (scheme.marksDeadline && new Date(scheme.marksDeadline) < new Date())) {
      return res.status(403).json({ message: 'Marks entry window is closed.' });
    }
    const allocation = authority.allocation || null;
    const filter = sheetForContext(allocation || { subjectId }, opts);
    const existing = await MarkSheet.findOne(filter).lean();
    if (req.body.revision !== undefined && req.body.revision !== (existing?.__v ?? 0)) {
      return res.status(409).json({ message: 'Marksheet changed since it was loaded. Reload before saving.' });
    }
    if (!hasExternalAuthority(req.user) && (existing?.status === 'Submitted' || scheme.published)) {
      return res.status(409).json({ message: 'Marksheet is locked. Use the correction workflow to change approved marks.' });
    }
    const roster = await rosterFor(req.user, subject, authority, opts, college);
    const authorized = new Set(roster.map((s) => s.rollno));

    if (!Array.isArray(req.body.entries) || req.body.entries.some((e) => !e || typeof e.rollno !== 'string')) {
      return res.status(400).json({ message: 'entries must be an array of student marks' });
    }
    const submittedRollnos = req.body.entries.map((e) => e.rollno);
    const duplicate = submittedRollnos.find((rollno, index) => submittedRollnos.indexOf(rollno) !== index);
    if (duplicate) return res.status(400).json({ message: `Duplicate student entry for ${duplicate}` });

    const isExternalAuthority = hasExternalAuthority(req.user);
    const maxOf = Object.fromEntries(
      scheme.components
        .filter((c) => isExternalAuthority || !/external|end|final/i.test(c.key))
        .map((c) => [c.key, c.max])
    );
    const entries = [];
    for (const raw of req.body.entries || []) {
      if (!authorized.has(raw.rollno)) {
        return res.status(403).json({ message: `${raw.rollno} is not in your authorized student roster` });
      }
      // A faculty draft must not erase components owned by the examination office.
      const previousEntry = existing?.entries?.find((e) => e.rollno === raw.rollno);
      const scores = Object.fromEntries(Object.entries(entriesOf(previousEntry?.scores))
        .filter(([key]) => !(key in maxOf)));
      for (const [key, value] of Object.entries(raw.scores || {})) {
        if (!(key in maxOf)) return res.status(400).json({ message: `Unsupported or unauthorized component: ${key}` });
        if (value === '' || value === null || value === undefined) continue;
        const n = Number(value);
        if (!['number', 'string'].includes(typeof value) || String(value).trim() === ''
            || !Number.isFinite(n) || n < 0 || n > maxOf[key] || !Number.isInteger(n)) {
          return res.status(400).json({ message: `Invalid ${key} marks for ${raw.rollno} (whole number from 0 to ${maxOf[key]})` });
        }
        scores[key] = n;
      }
      entries.push({ rollno: raw.rollno, scores, absent: Boolean(raw.absent) });
    }

    // Keep existing marks only for students still in the authorized roster.
    const sent = new Set(entries.map((e) => e.rollno));
    (existing?.entries || []).forEach((e) => {
      if (authorized.has(e.rollno) && !sent.has(e.rollno)) {
        const scores = e.scores instanceof Map ? Object.fromEntries(e.scores) : { ...(e.scores || {}) };
        entries.push({ rollno: e.rollno, scores, absent: Boolean(e.absent) });
      }
    });

    const submit = Boolean(req.body.submit);
    if (submit) {
      const byRoll = Object.fromEntries(entries.map((e) => [e.rollno, e]));
      const required = scheme.components.filter((c) => isExternalAuthority || !/external|end|final/i.test(c.key));
      const incomplete = roster.filter(({ rollno }) => {
        const e = byRoll[rollno];
        return !e || (!e.absent && required.some((c) => e.scores[c.key] === undefined));
      });
      if (incomplete.length) {
        return res.status(400).json({ message: `Marks missing for ${incomplete.length} student(s). Fill all or mark absent.` });
      }
    }

    const setup = await setupSnapshotFor(subjectId);
    const doc = await MarkSheet.findOneAndUpdate(
      existing ? { ...filter, _id: existing._id, __v: existing.__v } : filter,
      {
        $inc: { __v: 1 },
        $set: {
          subjectId,
          semesterId: subject.semesterId,
          entries,
          updatedBy: req.user.identifier,
          facultyId: req.user.identifier,
          courseId: allocation?.courseId || '',
          section: allocation?.section || opts.section || '',
          labGroup: allocation?.labGroup || opts.labGroup || '',
          batch: allocation?.batch || opts.batch || '',
          allocationId: allocation ? String(allocation._id) : '',
          sourceRequestId: allocation?.sourceRequestId ? String(allocation.sourceRequestId) : '',
          ...setup,
          ...(submit ? { status: 'Submitted', submittedAt: new Date() } : {})
        }
      },
      { new: true, upsert: !existing, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    if (!doc) return res.status(409).json({ message: 'Marksheet changed during saving. Reload before saving again.' });
    emitSync(submit ? 'marks.updated' : 'marks.draft', {
      users: [req.user.identifier], roles: ['hod', 'admin']
    }, { resourceId: doc._id, version: Date.now() });
    await recordAuthority(req, {
      action: submit ? 'marksheet-submitted' : 'marksheet-draft',
      entityType: 'MarkSheet', entityId: String(doc._id),
      decisionBy: req.user.identifier, toStatus: doc.status,
      comment: `${entries.length} student(s) · ${allocation ? 'approved allocation' : 'legacy allotment'}`
    });
    res.json({ message: submit ? 'Marks submitted' : 'Draft saved', status: doc.status });
  } catch (error) {
    sendError(res, error, 'Could not save marks');
  }
}

/* POST /api/marks/:subjectId/unlock (admin) */
export async function unlockMarkSheet(req, res) {
  try {
    await assertAcademicCollege(req, 'subject', req.params.subjectId, 'Subject');
    const doc = await MarkSheet.findOneAndUpdate(
      { subjectId: req.params.subjectId },
      { $set: { status: 'Draft', submittedAt: null } },
      { new: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'No marks entered for this subject yet' });
    res.json({ message: 'Unlocked for editing', status: doc.status });
  } catch (error) {
    sendError(res, error, 'Could not unlock marks');
  }
}

/* ---------------- Student results ---------------- */

const valueOr = (value, fallback) => (value === null || value === undefined || value === '' ? fallback : value);

// A row may come from the older publication schema (`marks`/`max`) or from the
// internal + external schema (`totalMarks`/`externalMarks`). Normalise both.
function externalOf(row) {
  const value = row?.externalMarks;
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') return Number(value.marks ?? row?.external ?? 0);
  return Number(valueOr(row?.external, 0));
}

// Build an ARRAY of {key, name, max, score} for one published subject row.
// Pending / withheld marks become `null` (never zero), every stored score is
// preserved, and both legacy (marks/max) and new (internal/external) rows work.
function partsFor(row, publication, scheme, rollno) {
  const defs = componentDefs(scheme);
  const snapshot = entriesOf(publication.internalSnapshot?.[rollno]);
  const internalScores = entriesOf(snapshot.components);
  const published = asArray(row?.parts);
  const publishedMap = entriesOf(published);
  const internalTotal = numeric(row?.internalTotal);
  const external = numeric(row?.externalMarks ?? row?.external);
  const withheld = /withheld/i.test(String(row?.status || ''));
  const pending = row?.status === 'Pending External'
    || (external === null && !row?.absent && publication.scope === 'final');

  // Component names/max from the scheme; fall back to whatever the row stored.
  const keys = defs.length ? defs : published.map((p) => ({
    key: String(p.key || p.name || ''), name: String(p.name || p.key || ''), max: numeric(p.max) ?? 0
  }));

  return keys.map((c) => {
    let score = null;
    if (!withheld) {
      if (publishedMap[c.key] !== undefined) {
        // Row parts are per subject — always prefer them over the per-student
        // snapshot, which can hold another subject's component scores.
        const raw = publishedMap[c.key];
        score = numeric(raw && typeof raw === 'object' ? (raw.score ?? raw.value) : raw);
      } else if (/external|end|final/i.test(c.key)) {
        score = pending ? null : external;
      } else if (internalScores[c.key] !== undefined) {
        score = numeric(internalScores[c.key]);
      } else if (keys.filter((p) => !/external|end|final/i.test(p.key)).length === 1) {
        score = internalTotal === null && Object.keys(internalScores).length
          ? (numeric(internalScores[c.key]) ?? null)
          : internalTotal;
      } else if (keys.length === 2) {
        // Two components: internal + external (the common 30/70 scheme).
        score = pending ? null : external;
      }
    }
    return { key: c.key, name: c.name, max: c.max, score };
  });
}

/** The one payload used by the result screen and the marksheet PDF. */
export async function resultsPayload(rollno, collegeId) {
  const student = await loadStudent(rollno, collegeId);
  if (!student) return null;

  const [publications, settings] = await Promise.all([
    ResultPublication.find({ 'rows.rollno': rollno, published: { $ne: false } }).sort({ semesterId: 1 }).lean(),
    getSettings()
  ]);
  const semesterIds = publications.map((p) => p.semesterId);
  const mine = publications.flatMap((p) => asArray(p.rows).filter((r) => r?.rollno === rollno));
  const [semesters, subjects, schemes] = await Promise.all([
    Semester.find({ semesterId: { $in: semesterIds } }).lean(),
    Subject.find({ subjectId: { $in: mine.map((r) => r.subjectId) } }).select('subjectId name credits type -_id').lean(),
    ResultScheme.find({ semesterId: { $in: semesterIds } }).lean()
  ]);
  const semMap = Object.fromEntries(semesters.map((s) => [s.semesterId, s]));
  const subMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
  const schemeMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s]));
  const examTitle = settings.examTitle || 'Examination';

  const results = publications.map((publication) => {
    const scheme = publication.schemeSnapshot || schemeMap[publication.semesterId] || defaultScheme(publication.semesterId);
    const passPercent = numeric(scheme.passPercent) ?? 40;
    const defs = componentDefs(scheme);
    const snapshot = entriesOf(publication.internalSnapshot?.[rollno]);

    const rows = asArray(publication.rows)
      .filter((r) => r?.rollno === rollno)
      .map((r) => {
        const parts = partsFor(r, publication, scheme, rollno);
        const internalScores = entriesOf(snapshot.components);
        const withheld = /withheld/i.test(String(r.status || ''));
        const absent = Boolean(r.absent);
        const external = numeric(r.externalMarks ?? r.external);
        // A legacy row (marks/max only) is a complete published value, never
        // "pending" just because it has no separate external field.
        const legacy = r.totalMarks === undefined && numeric(r.marks) !== null;
        const pending = /^Pending/.test(r.status || '')
          || (!legacy && publication.scope === 'final' && external === null && !absent);

        // Internal total: prefer the stored value; otherwise sum the component
        // scores. Never invent a zero when nothing was published.
        let internal = numeric(r.internalTotal);
        if (internal === null) {
          // Prefer this subject's own published part over the per-student snapshot.
          const ownPart = publishedMapForRow(r, /internal/i);
          if (ownPart !== null) internal = ownPart;
        }
        const max = numeric(r.maxMarks ?? r.max)
          ?? defs.reduce((n, c) => n + c.max, 0)
          ?? 100;
        const total = withheld || pending ? (absent ? 0 : null) : numeric(r.totalMarks ?? r.marks);
        const percentage = withheld || pending
          ? null
          : numeric(r.percentage) ?? (max ? Math.round(((total ?? 0) / max) * 1000) / 10 : 0);
        const graded = absent ? { grade: 'AB', points: 0, pass: false }
          : (percentage === null ? { grade: '', points: 0, pass: false } : gradeFor(percentage, passPercent));
        const pass = !withheld && !pending && !absent && Boolean(r.passed ?? graded.pass);
        const practical = parts.find((p) => /practical|lab/i.test(p.key)) || null;

        return {
          subjectId: r.subjectId,
          subjectCode: r.subjectId,
          name: r.subjectName || subMap[r.subjectId]?.name || r.subjectId,
          subjectName: r.subjectName || subMap[r.subjectId]?.name || r.subjectId,
          credits: numeric(r.credits) ?? numeric(subMap[r.subjectId]?.credits) ?? 0,
          type: r.type || subMap[r.subjectId]?.type || 'Theory',
          status: withheld ? 'Withheld' : pending ? 'Result Awaited'
            : absent ? 'Absent' : pass ? 'Pass' : 'Fail',
          pending,
          withheld,
          absent,
          parts,
          internal: withheld ? null : internal,
          external: withheld ? null : external,
          practical: withheld ? null : (practical ? practical.score : null),
          total,
          max,
          obtained: total,
          percentage,
          grade: withheld || pending ? '' : (r.grade || graded.grade),
          points: withheld || pending ? null : absent || !pass ? 0 : numeric(r.points) ?? graded.points,
          pass,
          passed: pass
        };
      });

    const credits = rows.reduce((n, r) => n + r.credits, 0);
    const pending = rows.some((r) => r.pending);
    const withheld = rows.some((r) => r.withheld);
    const publishedAt = publication.publishedAt || null;
    // Only published, non-withheld subjects contribute to the overall percentage.
    const counted = rows.filter((r) => !r.pending && !r.withheld && r.percentage !== null);
    const overallPercentage = counted.length
      ? Math.round((counted.reduce((n, r) => n + r.percentage, 0) / counted.length) * 10) / 10
      : null;
    const sgpa = gpa(rows.filter((r) => !r.pending && !r.withheld));
    const status = withheld ? 'Withheld' : pending ? 'Pending' : 'Published';
    const resultStatus = withheld ? 'Withheld' : pending ? 'Pending'
      : rows.length && rows.every((r) => r.pass) ? 'Pass' : 'Backlog';

    return {
      semesterId: publication.semesterId,
      sessionId: publication.sessionId || '',
      semesterName: semMap[publication.semesterId]?.name || publication.semesterId,
      academicYear: semMap[publication.semesterId]?.session || student.session || '',
      batch: student.session || '',
      department: student.courseName || student.courseId || '',
      programme: student.courseName || student.courseId || '',
      examinationName: examTitle,
      examinationType: publication.scope === 'final' ? 'Final examination' : 'Internal assessment',
      current: publication.semesterId === student.semesterId,
      published: true,
      scope: publication.scope,
      finalStatus: status,
      overallStatus: status,
      resultStatus,
      status,
      pending,
      withheld,
      publishedAt,
      version: publication.version || 1,
      previousVersion: publication.previousVersion ?? null,
      revised: Boolean(publication.previousVersion),
      revisedAt: publication.revisedAt || null,
      revisionReason: publication.revisionReason || '',
      // ALWAYS an array of {key, name, max} for table headers.
      components: defs,
      // Per-student internal component breakdown as an array.
      internalParts: asArray(snapshot.components).map((p) => ({
        key: String(p.key || ''),
        name: defs.find((c) => c.key === p.key)?.name || String(p.key || ''),
        max: defs.find((c) => c.key === p.key)?.max ?? 0,
        score: numeric(p.score ?? p.value)
      })),
      subjects: rows,
      credits,
      earnedCredits: rows.filter((r) => r.pass).reduce((n, r) => n + r.credits, 0),
      overallPercentage,
      sgpa,
      backlogs: rows.filter((r) => !r.pass && !r.pending && !r.withheld)
        .map((r) => ({ subjectId: r.subjectId, name: r.name, grade: r.grade })),
      passed: rows.length > 0 && rows.every((r) => r.pass)
    };
  });

  return {
    student: {
      rollno: student.rollno,
      name: student.name,
      enroll: student.enroll,
      courseId: student.courseId,
      courseName: student.courseName,
      semesterName: student.semesterName,
      session: student.session || '',
      department: student.courseName || student.courseId || ''
    },
    institutionName: settings.institutionName,
    examTitle,
    results,
    cgpa: gpa(results.flatMap((r) => r.subjects).filter((s) => !s.pending && !s.withheld)),
    gradeScale: GRADE_SCALE
  };
}

/* GET /api/results/me — every semester in which this student appears in a
   published result. Students only ever see the published snapshot. */
export async function myResults(req, res) {
  try {
    const payload = await resultsPayload(req.user.identifier, req.collegeId);
    if (!payload) return res.status(404).json({ message: 'Student not found' });
    res.json(payload);
  } catch (error) {
    sendError(res, error, 'Could not load results');
  }
}

/* GET /api/results/me/:semesterId/pdf — own published marksheet as a real PDF.
   The lines are generated from the same snapshot as the result screen. */
export async function resultMarksheetPdf(req, res) {
  try {
    const payload = await resultsPayload(req.user.identifier, req.collegeId);
    if (!payload) return res.status(404).json({ message: 'Student not found' });
    const semesterId = req.params.semesterId || payload.results.at(-1)?.semesterId;
    const result = payload.results.find((r) => r.semesterId === semesterId);
    if (!result) return res.status(404).json({ message: 'No published result for this semester' });

    const cell = (text, width) => String(text ?? '').padEnd(width, ' ');
    const show = (value) => (value === null || value === undefined || value === '' || Number.isNaN(value) ? '-' : value);
    const maxOf = (pattern) => result.components.find((c) => pattern.test(c.key))?.max ?? '-';
    const finalText = result.finalStatus === 'Withheld' ? 'WITHHELD'
      : result.finalStatus === 'Published' ? 'Published'
        : 'PENDING (external marks awaited)';

    const lines = [
      { text: payload.institutionName || 'Institution', bold: true, size: 15, gap: 22 },
      { text: `${payload.student.department || payload.student.courseName || ''}${result.academicYear ? `    Academic year: ${result.academicYear}` : ''}`, gap: 16 },
      { text: `${result.examinationName} - ${result.semesterName}`, bold: true, size: 12, gap: 20 },
      { text: `Name: ${payload.student.name}    Roll number: ${payload.student.rollno}`, gap: 16 },
      { text: `Enrolment: ${show(payload.student.enroll)}    Batch: ${show(result.batch)}    Semester: ${result.semesterName}`, gap: 16 },
      { text: `Final result: ${finalText}`, bold: true, gap: 20 },
      { rule: true, gap: 10 },
      { text: `${cell('Subject', 28)}${cell('Internal', 13)}${cell('External', 13)}${cell('Total', 12)}${cell('Grade', 8)}Result`, bold: true, gap: 18 }
    ];
    result.subjects.forEach((s) => {
      const internalText = s.withheld || s.internal === null ? '-' : `${show(s.internal)}/${maxOf(/internal|test|assignment|viva|practical|lab/i)}`;
      const externalText = s.withheld || s.pending || s.external === null ? 'pending' : `${show(s.external)}/${maxOf(/external|end/i)}`;
      const totalText = s.withheld ? 'withheld' : s.pending ? 'pending' : `${show(s.total)}/${show(s.max)}`;
      const outcome = s.withheld ? 'WITHHELD' : s.pending ? 'PENDING' : s.absent ? 'AB' : s.pass ? 'PASS' : 'FAIL';
      const grade = s.withheld || s.pending ? '-' : show(s.absent ? 'AB' : s.grade);
      lines.push({ text: `${cell(`${s.subjectCode} ${s.name}`.slice(0, 27), 28)}${cell(internalText, 13)}${cell(externalText, 13)}${cell(totalText, 12)}${cell(grade, 8)}${outcome}`, gap: 16 });
    });
    lines.push({ rule: true, gap: 10 });
    const earned = result.subjects.reduce((n, s) => n + (s.total || 0), 0);
    lines.push({ text: ` marks obtained: ${show(earned)}    Overall %: ${show(result.overallPercentage)}    SGPA: ${show(result.sgpa)}    CGPA: ${show(payload.cgpa)}`, bold: true, gap: 18 });
    lines.push({ text: `Credits: ${result.credits} (earned ${result.earnedCredits})    Status: ${result.resultStatus || '-'}    Backlogs: ${result.backlogs?.length || 0}`, gap: 16 });
    lines.push({ text: `Published: ${result.publishedAt ? new Date(result.publishedAt).toLocaleDateString('en-IN') : '-'}    Version: ${show(result.version)}${result.revised ? ` (revised, previous v${show(result.previousVersion)})` : ''}`, gap: 16 });
    lines.push({ text: 'Computer-generated statement from the published result snapshot. Controller of Examinations.', size: 9, gap: 14 });

    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${pdfFilename(`marksheet-${semesterId}-${payload.student.rollno}`)}"`);
    res.send(buildPdf(lines, { title: `Marksheet ${semesterId} ${payload.student.rollno}`, author: payload.institutionName || 'DMS' }));
  } catch (error) {
    sendError(res, error, 'Could not generate marksheet PDF');
  }
}

/* ---------------- External marks entry (Exam Cell) ---------------- */

/* POST /api/results/external-marks { sessionId, rollno, subjectId, externalMarks } */
export async function enterExternalMarks(req, res) {
  try {
    const { sessionId, rollno, subjectId, externalMarks } = req.body;
    if (!sessionId || !rollno || !subjectId || externalMarks === undefined) return res.status(400).json({ message: 'Session, rollno, subjectId and externalMarks are required' });

    const college = await assertAcademicCollege(req, 'subject', subjectId, 'Subject');
    await assertAcademicCollege(req, 'student', rollno, 'Student');
    const [subject, student] = await Promise.all([
      Subject.findOne({ subjectId }).lean(),
      Student.findOne({ rollno, collegeId: collegeIdQuery(college) }).select('name semesterId semesterHistory -_id').lean()
    ]);
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.semesterId !== subject.semesterId
        && !student.semesterHistory?.some((h) => h.semesterId === subject.semesterId)) {
      return res.status(403).json({ message: 'Subject is outside the student academic history' });
    }
    const examSession = await ExamSession.findOne({ sessionId }).lean();
    if (examSession) await assertAcademicCollege(req, 'semester', examSession.semesterId, 'Examination session');
    if (examSession && examSession.semesterId !== subject.semesterId
        && !examSession.backlogSubjects?.some((s) => s.subjectId === subjectId)) {
      return res.status(400).json({ message: 'Subject does not belong to this examination session' });
    }
    if (subject.type === 'Elective' && !await ElectiveRegistration.exists({ rollno, subjectId, status: 'Approved' })) {
      return res.status(403).json({ message: 'Student has no approved registration for this elective' });
    }
    const scheme = await schemeFor(subject.semesterId);
    const externalComponents = scheme.components.filter((c) => /external|end|final/i.test(c.key));
    if (externalComponents.length !== 1) return res.status(400).json({ message: 'External entry requires exactly one configured external component' });
    if (!['number', 'string'].includes(typeof externalMarks) || String(externalMarks).trim() === ''
        || !Number.isFinite(Number(externalMarks)) || Number(externalMarks) < 0 || Number(externalMarks) > externalComponents[0].max) {
      return res.status(400).json({ message: `External marks must be a number from 0 to ${externalComponents[0].max}` });
    }
    const internal = await internalForStudent(rollno, subjectId, subject.semesterId, scheme, sessionId);
    const complete = scheme.components.filter((c) => !/external|end|final/i.test(c.key))
      .every((c) => numeric(internal.scores[c.key]) !== null);
    const total = complete ? internal.total + Number(externalMarks) : null;
    const maxPossible = scheme.components.reduce((n, c) => n + c.max, 0);
    const percentage = complete && maxPossible ? Math.round((total / maxPossible) * 1000) / 10 : null;
    const graded = complete ? gradeFor(total / maxPossible * 100, scheme.passPercent) : { grade: '' };
    const status = complete ? 'Complete' : 'Pending Internal';

    const doc = await Marks.findOneAndUpdate(
      { rollno, subjectId, session: sessionId, examType: 'Final' },
      {
        $set: {
          semesterId: subject.semesterId,
          studentName: student?.name || '',
          subjectName: subject.name,
          internal: internal.scores,
          external: Number(externalMarks),
          totalMarks: total,
          maxMarks: maxPossible,
          percentage,
          grade: graded.grade,
          status,
          ...(await setupSnapshotFor(subjectId))
        }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    res.json({
      message: 'External marks entered',
      marks: { internal: Object.keys(internal.scores).length ? internal.total : null, external: Number(externalMarks), total, percentage, grade: graded.grade, status, _id: doc._id }
    });
  } catch (error) {
    sendError(res, error, 'Could not enter external marks');
  }
}

/* POST /api/results/finalize/:semesterId { reason }
   Publishes one immutable snapshot. A subject with no external marks stays
   Pending — it is never silently treated as zero. */
export async function finalizeResults(req, res) {
  try {
    const { semesterId } = req.params;
    const college = await assertAcademicCollege(req, 'semester', semesterId, 'Semester');
    const base = await schemeFor(semesterId);
    const maxMarks = base.components.reduce((n, c) => n + c.max, 0);
    const internalMax = base.components.filter((c) => /internal/i.test(c.key)).reduce((n, c) => n + c.max, 0)
      || base.components.slice(0, -1).reduce((n, c) => n + c.max, 0);
    const externalMax = base.components.filter((c) => /external|end/i.test(c.key)).reduce((n, c) => n + c.max, 0)
      || maxMarks - internalMax;

    const [students, subjects, allMarks, previous, electives] = await Promise.all([
      Student.find({ semesterId, collegeId: collegeIdQuery(college) }).select('rollno name -_id').sort({ rollno: 1 }).lean(),
      Subject.find({ semesterId }).select('subjectId name credits type -_id').sort({ subjectId: 1 }).lean(),
      Marks.find({ $or: [{ semesterId }, { session: semesterId }], examType: 'Final',
        ...(req.body.sessionId ? { session: req.body.sessionId } : {}) }).lean(),
      ResultPublication.findOne({ semesterId }).lean(),
      ElectiveRegistration.find({ semesterId, status: 'Approved' }).lean()
    ]);
    const attemptKeys = new Set();
    for (const mark of allMarks) {
      const key = `${mark.rollno}|${mark.subjectId}`;
      if (attemptKeys.has(key)) return res.status(409).json({ message: 'Multiple examination attempts exist. Select an explicit sessionId.' });
      attemptKeys.add(key);
    }
    const markMap = Object.fromEntries(allMarks.map((m) => [`${m.rollno}|${m.subjectId}`, m]));

    const rows = [];
    const internalSnapshot = {};
    const externalMap = {};
    const finalTotals = {};
    let pendingCount = 0;

    for (const st of students) {
      for (const sub of subjects) {
        if (sub.type === 'Elective' && !electives.some((e) => e.rollno === st.rollno && e.subjectId === sub.subjectId)) continue;
        const marks = markMap[`${st.rollno}|${sub.subjectId}`];
        const internal = await internalForStudent(st.rollno, sub.subjectId, semesterId, base, marks?.session || req.body.sessionId);
        // No published component scores means "not published", never zero.
        const internalTotal = Object.keys(internal.scores).length ? internal.total : null;
        let external = null;
        let absent = false;
        let status = 'Pending External';
        let total = null;
        let percentage = null;
        let grade = '';
        let passed = false;

        if (marks) {
          external = marks.external === undefined || marks.external === null ? null : Number(marks.external);
          absent = Boolean(marks.absent) || marks.status === 'Absent';
          if (marks.revaluation?.status === 'Revised') {
            total = Number(marks.revisedMarks ?? internalTotal + (external ?? 0));
            const rawPercentage = maxMarks ? total / maxMarks * 100 : 0;
            percentage = Math.round(rawPercentage * 10) / 10;
            const graded = gradeFor(rawPercentage, base.passPercent);
            grade = graded.grade;
            passed = graded.pass;
            status = Number.isFinite(total) ? 'Published' : 'Pending External';
          } else if (marks.status === 'Withheld') {
            status = 'Withheld';
          } else if (absent) {
            status = 'Absent';
            total = 0;
            grade = 'AB';
          } else if (external !== null) {
            const complete = base.components.filter((c) => !/external|end|final/i.test(c.key))
              .every((c) => numeric(internal.scores[c.key]) !== null);
            if (!complete) status = 'Pending Internal';
            else {
              total = internalTotal + external;
              const rawPercentage = maxMarks ? total / maxMarks * 100 : 0;
              percentage = Math.round(rawPercentage * 10) / 10;
              const graded = gradeFor(rawPercentage, base.passPercent);
              grade = graded.grade;
              passed = graded.pass;
              status = 'Published';
            }
          }
        }
        if (status.startsWith('Pending')) pendingCount += 1;

        rows.push({
          rollno: st.rollno,
          name: st.name,
          subjectId: sub.subjectId,
          subjectName: sub.name,
          credits: sub.credits ?? 0,
          type: sub.type,
          points: passed ? gradeFor(total / maxMarks * 100, base.passPercent).points : 0,
          internalTotal,
          externalMarks: external,
          totalMarks: total,
          maxMarks,
          marks: total ?? 0, // legacy readers
          max: maxMarks,
          percentage,
          grade,
          passed,
          absent,
          status,
          parts: (base.components || []).map((c) => ({
            key: c.key,
            name: c.name,
            max: c.max,
            score: /external|end|final/i.test(c.key) ? external : (numeric(internal.scores[c.key]) ?? null)
          }))
        });
        internalSnapshot[st.rollno] = internalSnapshot[st.rollno] || { totalInternal: 0, maxInternal: internalMax, components: internal.scores };
        internalSnapshot[st.rollno].totalInternal += internalTotal ?? 0;
        externalMap[st.rollno] = externalMap[st.rollno] || { marks: 0, max: externalMax, status: 'Pending' };
        if (external !== null) {
          externalMap[st.rollno].marks += external;
          externalMap[st.rollno].status = 'Entered';
        }
        finalTotals[st.rollno] = finalTotals[st.rollno] || { total: 0, percentage: 0, grade: '' };
        finalTotals[st.rollno].total += total ?? 0;
      }
    }
    Object.values(finalTotals).forEach((row) => {
      row.percentage = maxMarks ? Math.round((row.total / (maxMarks * subjects.length)) * 1000) / 10 : 0;
    });

    const version = (previous?.version || 0) + 1;
    const setup = subjects.length ? await setupSnapshotFor(subjects[0].subjectId) : { batchId: '', programmeApprovalId: '', syllabusVersion: '' };
    const publication = await storePublication({
          semesterId,
          scope: 'final',
          sessionId: req.body.sessionId || '',
          schemeSnapshot: { components: base.components, passPercent: base.passPercent },
          published: true,
          publishedAt: new Date(),
          publishedBy: req.user.identifier,
          reason: String(req.body.reason || '').trim(),
          rows,
          internalSnapshot,
          externalMarks: externalMap,
          finalTotals,
          previousVersion: previous?.version || null,
          revisedAt: previous ? new Date() : null,
          ...setup
    }, previous);

    // A real transition (first publication or a new revision) must reach the
    // students. storePublication returns the previous document unchanged for a
    // repeated identical finalization, so no duplicate notification is sent.
    if (publication.version !== (previous?.version || 0)) {
      const recipients = [...new Set(rows
        .filter((row) => ['Published', 'Absent'].includes(row.status))
        .map((row) => row.rollno))];
      if (!previous && recipients.length) {
        const notificationCollege = resolveCollegeId(college);
        await Notification.insertMany(recipients.map((rollno) => ({
          title: 'Result published',
          message: `Your result for ${semesterId} has been published. View your marks and grade card.`,
          audience: 'student',
          recipient: rollno,
          category: 'result',
          link: `/student/results?semesterId=${encodeURIComponent(semesterId)}`,
          recordId: semesterId,
          collegeId: notificationCollege,
          createdBy: req.user.identifier
        })));
      }
      emitSync(previous ? 'result.updated' : 'result.published', {
        users: recipients,
        roles: ['hod', 'dean', 'admin', 'examCell']
      }, { resourceId: semesterId, version: Date.now() });
    }

    await recordAuthority(req, {
      action: 'finalize-results', entityType: 'ResultPublication', entityId: semesterId,
      decisionBy: req.body.approvedBy || req.user.identifier,
      toStatus: 'Published',
      comment: pendingCount ? `${pendingCount} subject(s) pending external marks` : ''
    });
    res.json({
      message: pendingCount ? `Final results published with ${pendingCount} subject(s) pending external marks` : 'Final results published',
      publication: { semesterId, version: publication.version, scope: 'final', pending: pendingCount > 0 },
      rows
    });
  } catch (error) {
    sendError(res, error, 'Could not finalize results');
  }
}

/* ---------------- Revaluation requests ---------------- */

/* POST /api/results/revaluation-request — student applies for revaluation */
export async function applyRevaluation(req, res) {
  try {
    const { subjectId, sessionId, reason, components } = req.body;
    // Students always act as themselves; only staff may target another rollno.
    const rollno = req.user.role === 'student' ? req.user.identifier : String(req.body.rollno || '').trim();
    if (!rollno || !subjectId || !sessionId || !reason) return res.status(400).json({ message: 'rollno, subjectId, sessionId and reason are required' });
    if (typeof subjectId !== 'string' || typeof sessionId !== 'string' || typeof reason !== 'string') {
      return res.status(400).json({ message: 'subjectId, sessionId and reason must be text' });
    }
    if (reason.trim().length > 1000) return res.status(400).json({ message: 'Keep the reason under 1000 characters' });
    // Same list as the RevaluationRequest model.
    const COMPONENTS = RevaluationRequest.schema.path('components').caster.enumValues;
    if (components !== undefined && (!Array.isArray(components) || !components.length || components.length > COMPONENTS.length
      || components.some((c) => !COMPONENTS.includes(c)))) {
      return res.status(400).json({ message: `Choose what to re-check: ${COMPONENTS.join(', ')}` });
    }
    const exam = await ExamSession.findOne({ sessionId }).lean();
    const semesterId = exam?.semesterId || sessionId;
    await assertAcademicCollege(req, 'semester', semesterId, 'Examination session');
    await assertAcademicCollege(req, 'subject', subjectId, 'Subject');
    if (req.user.role === 'student') {
      const student = await loadStudent(rollno, req.collegeId);
      if (!student) return res.status(404).json({ message: 'Student not found' });
      const semesters = await studentSemesters(student);
      if (!semesters.some((s) => s.semesterId === semesterId)) {
        return res.status(403).json({ message: 'This examination session is not yours' });
      }
    } else {
      await assertAcademicCollege(req, 'student', rollno, 'Student');
    }
    const publication = await ResultPublication.findOne({ semesterId, published: { $ne: false },
      rows: { $elemMatch: { rollno, subjectId } } }).lean();
    const row = publication?.rows.find((r) => r.rollno === rollno && r.subjectId === subjectId);
    if (!row || /^Pending|Withheld/i.test(row.status || '') || (publication.sessionId && publication.sessionId !== sessionId)) {
      return res.status(400).json({ message: 'An eligible published result for this examination is required' });
    }

    // One request per published subject result (B11). When the publication has
    // no session, the session id the client sends can be the semester id or
    // any session of the semester, so all of those count as the same result.
    const sameResult = publication.sessionId
      ? [publication.sessionId]
      : [semesterId, ...(await ExamSession.distinct('sessionId', { semesterId }))];
    const existing = await RevaluationRequest.findOne({ rollno, subjectId, sessionId: { $in: sameResult } });
    if (existing) return res.status(409).json({ message: 'Revaluation request already exists for this subject' });

    const doc = await RevaluationRequest.create({
      rollno,
      subjectId,
      sessionId,
      reason,
      components: components || ['full'],
      status: 'Pending'
    });

    res.status(201).json({ message: 'Revaluation request submitted', request: doc });
  } catch (error) {
    sendError(res, error, 'Could not submit revaluation request');
  }
}

/* GET /api/results/revaluation-requests?sessionId= — list pending revaluation requests */
export async function listRevaluationRequests(req, res) {
  try {
    const { sessionId } = req.query;
    // Students may only see their own requests; staff sees their college's queue.
    const query = req.user.role === 'student'
      ? { rollno: req.user.identifier }
      : { rollno: { $in: await Student.distinct('rollno', { collegeId: collegeQuery(req) }) } };
    if (sessionId) query.sessionId = sessionId;
    const requests = await RevaluationRequest.find(query)
      .sort({ createdAt: 1 })
      .lean();
    res.json(requests);
  } catch (error) {
    sendError(res, error, 'Could not load revaluation requests');
  }
}

/* PUT /api/results/revaluation-requests/:id/review — Exam Cell reviews request */
export async function reviewRevaluation(req, res) {
  try {
    const { id } = req.params;
    const { status, revisedMarks, revisedExternalMarks, remark } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) return res.status(400).json({ message: 'Status must be Approved or Rejected' });

    const request = await RevaluationRequest.findById(id).lean();
    if (!request) return res.status(404).json({ message: 'Revaluation request not found' });
    await assertAcademicCollege(req, 'student', request.rollno, 'Student');
    await assertAcademicCollege(req, 'subject', request.subjectId, 'Subject');
    const requestExam = await ExamSession.findOne({ sessionId: request.sessionId }).lean();
    await assertAcademicCollege(req, 'semester', requestExam?.semesterId || request.sessionId, 'Examination session');
    if (!['Pending', 'Under Review'].includes(request.status)) return res.status(409).json({ message: 'This request has already been decided' });
    let revision = {};
    let outcome = null;
    if (status === 'Approved') {
      const exam = await ExamSession.findOne({ sessionId: request.sessionId }).lean();
      const semesterId = exam?.semesterId || request.sessionId;
      const previous = await ResultPublication.findOne({ semesterId, published: { $ne: false } }).lean();
      const row = previous?.rows.find((r) => r.rollno === request.rollno && r.subjectId === request.subjectId);
      if (!row) return res.status(409).json({ message: 'Published subject result not found' });
      const scheme = previous.schemeSnapshot || await schemeFor(semesterId);
      const max = row.maxMarks ?? row.max;
      const ext = scheme.components.filter((c) => /external|end|final/i.test(c.key));
      const total = revisedExternalMarks !== undefined
        ? Number(revisedExternalMarks) + Number(row.internalTotal) : Number(revisedMarks);
      const input = revisedExternalMarks !== undefined ? revisedExternalMarks : revisedMarks;
      if (!['number', 'string'].includes(typeof input) || String(input).trim() === ''
          || !Number.isFinite(total) || total < 0 || total > max) {
        return res.status(400).json({ message: `Revised total must be between 0 and ${max}` });
      }
      const external = total - Number(row.internalTotal);
      if (numeric(row.internalTotal) === null || ext.length !== 1 || external < 0 || external > ext[0].max) {
        return res.status(400).json({ message: 'Revised external marks must fit the published scheme and preserve internal marks' });
      }
      const percentage = total / max * 100;
      const graded = gradeFor(percentage, scheme.passPercent);
      const rows = previous.rows.map((r) => r !== row ? r : {
        ...r, totalMarks: total, marks: total, externalMarks: external,
        percentage: Math.round(percentage * 10) / 10, grade: graded.grade,
        points: graded.points, passed: graded.pass, absent: false, status: 'Published',
        parts: (row.parts || []).map((p) => /external|end|final/i.test(p.key) ? { ...p, score: external } : p)
      });
      const { _id, revisions, __v, createdAt, updatedAt, ...fields } = previous;
      await storePublication({ ...fields, rows, revisionReason: String(remark || request.reason),
        publishedBy: req.user.identifier }, previous);
      // Keep the effective assessment in step with the versioned publication.
      // The preceding publication revision retains the original official marks.
      await Marks.findOneAndUpdate(
        { rollno: request.rollno, subjectId: request.subjectId, session: request.sessionId, examType: 'Final' },
        { $set: {
          semesterId, external, totalMarks: total, maxMarks: max,
          percentage: Math.round(percentage * 10) / 10, grade: graded.grade, status: 'Published',
          internal: Object.fromEntries((row.parts || [])
            .filter((p) => !/external|end|final/i.test(p.key) && numeric(p.score) !== null)
            .map((p) => [p.key, p.score])),
          'revaluation.status': 'Revised', 'revaluation.revisedAt': new Date(),
          revisedMarks: total, revisedPercentage: Math.round(percentage * 10) / 10,
          revisedGrade: graded.grade
        } },
        { upsert: true, runValidators: true }
      );
      revision = { revisedMarks: total, revisedPercentage: Math.round(percentage * 10) / 10, revisedGrade: graded.grade };
      outcome = { semesterId, max };
    }
    const doc = await RevaluationRequest.findOneAndUpdate({ _id: id, status: request.status }, {
      $set: {
        status,
        reviewedBy: req.user.identifier,
        reviewedAt: new Date(),
        remark,
        ...revision
      }
    }, { new: true, runValidators: true }).lean();

    if (!doc) return res.status(409).json({ message: 'Request changed during review; reload its current status' });
    if (outcome) {
      emitSync('result.updated', {
        users: [request.rollno],
        roles: ['hod', 'dean', 'admin', 'examCell']
      }, { resourceId: outcome.semesterId, version: Date.now() });
      await Notification.create({
        title: 'Revaluation result updated',
        message: `Your revaluation for ${request.subjectId} (${request.sessionId}) is approved. Revised total: ${revision.revisedMarks}/${outcome.max}, grade ${revision.revisedGrade}.`,
        audience: 'student',
        recipient: request.rollno,
        category: 'result',
        link: `/student/results?semesterId=${encodeURIComponent(outcome.semesterId)}`,
        recordId: request.sessionId,
        collegeId: resolveCollegeId(req.collegeId || req.user?.collegeId),
        createdBy: req.user.identifier
      });
    } else if (status === 'Rejected') {
      // The student is told about a rejection too, not only an approval.
      await Notification.create({
        title: 'Revaluation request not accepted',
        message: `Your revaluation request for ${request.subjectId} (${request.sessionId}) was not accepted.${remark ? ` Remark: ${String(remark).trim()}` : ''} Your published marks are unchanged.`,
        audience: 'student',
        recipient: request.rollno,
        category: 'result',
        link: '/student/results',
        recordId: request.sessionId,
        collegeId: resolveCollegeId(req.collegeId || req.user?.collegeId),
        createdBy: req.user.identifier
      });
    }
    await recordAuthority(req, { action: 'review-revaluation', entityType: 'RevaluationRequest',
      entityId: id, decisionBy: req.user.identifier, toStatus: status, comment: String(remark || '') });

    res.json({ message: `Revaluation ${status.toLowerCase()}`, request: doc });
  } catch (error) {
    sendError(res, error, 'Could not review revaluation request');
  }
}
