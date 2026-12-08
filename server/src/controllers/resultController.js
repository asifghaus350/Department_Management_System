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
import { getSettings } from '../utils/settings.js';
import { loadStudent, studentSemesters } from './studentPortalController.js';
import { sendError } from '../utils/crud.js';

async function schemeFor(semesterId) {
  return (await ResultScheme.findOne({ semesterId }).lean()) || defaultScheme(semesterId);
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'part';

const asObject = (value) => (value instanceof Map ? Object.fromEntries(value) : (value || {}));

// Internal marks are entered on the faculty mark sheet (one Marks document per
// subject with `entries[].scores`). The exam-cell flow keeps one Marks document
// per student. Read both so the 24/30 entered by faculty is never lost.
export async function internalForStudent(rollno, subjectId, semesterId, scheme) {
  const own = await Marks.findOne({ rollno, subjectId, semesterId, examType: 'Final' }).lean();
  const stored = asObject(own?.internal);
  if (Object.keys(stored).length) {
    const scores = {};
    Object.entries(stored).forEach(([key, value]) => { scores[key] = Number(value) || 0; });
    return { scores, total: Object.values(scores).reduce((n, v) => n + v, 0) };
  }
  const sheet = await MarkSheet.findOne({ subjectId, semesterId }).lean();
  const entry = (sheet?.entries || []).find((e) => e.rollno === rollno);
  const all = asObject(entry?.scores);
  const scores = {};
  (scheme.components || []).forEach((c) => {
    if (!/external|end/i.test(c.key) && all[c.key] !== undefined && all[c.key] !== null && all[c.key] !== '') {
      scores[c.key] = Number(all[c.key]) || 0;
    }
  });
  return { scores, total: Object.values(scores).reduce((n, v) => n + v, 0) };
}

/* ---------------- Scheme + publishing (admin) ---------------- */

/* GET /api/results/scheme/:semesterId */
export async function getScheme(req, res) {
  try {
    res.json({ ...(await schemeFor(req.params.semesterId)), gradeScale: GRADE_SCALE });
  } catch (error) {
    sendError(res, error, 'Could not load scheme');
  }
}

/* PUT /api/results/scheme/:semesterId */
export async function saveScheme(req, res) {
  try {
    const { semesterId } = req.params;
    if (!(await Semester.exists({ semesterId }))) return res.status(404).json({ message: 'Semester not found' });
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
    const [scheme, subjects, studentCount, sheets] = await Promise.all([
      schemeFor(semesterId),
      Subject.find({ semesterId }).sort({ subjectId: 1 }).lean(),
      Student.countDocuments({ semesterId }),
      MarkSheet.find({ semesterId }).lean()
    ]);
    const allotments = await FacultySubject.find({ subjectId: { $in: subjects.map((s) => s.subjectId) } }).lean();
    const faculty = await Faculty.find({ facultyId: { $in: allotments.map((a) => a.facultyId) } })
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
    if (published) {
      // Notify every student of the semester; the link opens the exact result.
      const students = await Student.find({ semesterId }).select('rollno -_id').lean();
      if (students.length) {
        await Notification.insertMany(students.map((s) => ({
          title: 'Result published',
          message: `Your result for ${semesterId} has been published. View your marks and grade card.`,
          audience: 'student',
          recipient: s.rollno,
          category: 'result',
          link: `/student/results?semesterId=${encodeURIComponent(semesterId)}`,
          recordId: semesterId,
          createdBy: req.user.identifier
        })));
      }
    }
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
export async function canEdit(user, subjectId) {
  if (user.role === 'admin') return true;
  if (user.role !== 'faculty') return false;
  return Boolean(await FacultySubject.exists({ facultyId: user.identifier, subjectId }));
}

/* GET /api/marks/subjects — faculty: allotted subjects with sheet status */
export async function facultyMarkSubjects(req, res) {
  try {
    const allotments = await FacultySubject.find({ facultyId: req.user.identifier }).lean();
    const ids = allotments.map((a) => a.subjectId);
    const [subjects, sheets] = await Promise.all([
      Subject.find({ subjectId: { $in: ids } }).lean(),
      MarkSheet.find({ subjectId: { $in: ids } }).select('subjectId status entries.rollno').lean()
    ]);
    const semesters = await Semester.find({ semesterId: { $in: subjects.map((s) => s.semesterId) } }).lean();
    const schemes = await ResultScheme.find({ semesterId: { $in: subjects.map((s) => s.semesterId) } }).lean();
    const semName = Object.fromEntries(semesters.map((s) => [s.semesterId, s.name]));
    const pub = Object.fromEntries(schemes.map((s) => [s.semesterId, s.published]));
    res.json(subjects.map((s) => {
      const sheet = sheets.find((x) => x.subjectId === s.subjectId);
      return {
        subjectId: s.subjectId,
        name: s.name,
        semesterId: s.semesterId,
        semesterName: semName[s.semesterId] || s.semesterId,
        status: sheet?.status || 'Not started',
        published: Boolean(pub[s.semesterId])
      };
    }));
  } catch (error) {
    sendError(res, error, 'Could not load subjects');
  }
}

/* GET /api/marks/:subjectId */
export async function getMarkSheet(req, res) {
  try {
    const { subjectId } = req.params;
    if (!(await canEdit(req.user, subjectId))) return res.status(403).json({ message: 'This subject is not allotted to you' });
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const [scheme, sheet, students] = await Promise.all([
      schemeFor(subject.semesterId),
      MarkSheet.findOne({ subjectId }).lean(),
      Student.find({ semesterId: subject.semesterId }).select('rollno name enroll -_id').sort({ rollno: 1 }).lean()
    ]);
    const byRoll = Object.fromEntries((sheet?.entries || []).map((e) => [e.rollno, e]));
    const status = sheet?.status || 'Draft';
    res.json({
      subject,
      scheme,
      status,
      locked: req.user.role !== 'admin' && (status === 'Submitted' || scheme.published),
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
    if (!(await canEdit(req.user, subjectId))) return res.status(404).json({ message: 'This subject is not allotted to you' });
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const scheme = await schemeFor(subject.semesterId);
    const existing = await MarkSheet.findOne({ subjectId });

    const maxOf = Object.fromEntries(scheme.components.map((c) => [c.key, c.max]));
    const entries = [];
    for (const raw of req.body.entries || []) {
      const scores = {};
      for (const [key, value] of Object.entries(raw.scores || {})) {
        if (!(key in maxOf) || value === '' || value === null || value === undefined) continue;
        const n = Number(value);
        if (Number.isNaN(n) || n < 0 || n > maxOf[key]) {
          return res.status(400).json({ message: `Invalid ${key} marks for ${raw.rollno} (0 to ${maxOf[key]})` });
        }
        scores[key] = n;
      }
      entries.push({ rollno: raw.rollno, scores, absent: Boolean(raw.absent) });
    }

    // Keep marks of students that were not part of this request.
    const sent = new Set(entries.map((e) => e.rollno));
    (existing?.entries || []).forEach((e) => {
      if (!sent.has(e.rollno)) {
        const scores = e.scores instanceof Map ? Object.fromEntries(e.scores) : { ...(e.scores || {}) };
        entries.push({ rollno: e.rollno, scores, absent: Boolean(e.absent) });
      }
    });

    const submit = Boolean(req.body.submit);
    if (submit) {
      const roster = await Student.find({ semesterId: subject.semesterId }).select('rollno -_id').lean();
      const byRoll = Object.fromEntries(entries.map((e) => [e.rollno, e]));
      const incomplete = roster.filter(({ rollno }) => {
        const e = byRoll[rollno];
        return !e || (!e.absent && scheme.components.some((c) => e.scores[c.key] === undefined));
      });
      if (incomplete.length) {
        return res.status(400).json({ message: `Marks missing for ${incomplete.length} student(s). Fill all or mark absent.` });
      }
    }

    const setup = await setupSnapshotFor(subjectId);
    const doc = await MarkSheet.findOneAndUpdate(
      { subjectId },
      {
        $set: {
          semesterId: subject.semesterId,
          entries,
          updatedBy: req.user.identifier,
          ...setup,
          ...(submit ? { status: 'Submitted', submittedAt: new Date() } : {})
        }
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ message: submit ? 'Marks submitted' : 'Draft saved', status: doc.status });
  } catch (error) {
    sendError(res, error, 'Could not save marks');
  }
}

/* POST /api/marks/:subjectId/unlock (admin) */
export async function unlockMarkSheet(req, res) {
  try {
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

function partsFor(row, publication, scheme, rollno) {
  if (publication.scope !== 'final') {
    const snapshot = publication.internalSnapshot?.[rollno];
    const stored = snapshot?.components;
    if (stored) {
      const entries = stored instanceof Map ? [...stored.entries()] : Object.entries(stored);
      return entries.map(([key, score]) => ({
        key,
        name: scheme.components.find((c) => c.key === key)?.name || key,
        max: scheme.components.find((c) => c.key === key)?.max || 0,
        score
      }));
    }
    return [];
  }
  if (row.internalTotal === undefined && row.externalMarks === undefined) return [];
  return (scheme.components || []).map((c) => ({
    key: c.key,
    name: c.name,
    max: c.max,
    score: /internal/i.test(c.key) ? valueOr(row.internalTotal, 0) : externalOf(row)
  }));
}

/** The one payload used by the result screen and the marksheet PDF. */
export async function resultsPayload(rollno) {
  const student = await loadStudent(rollno);
  if (!student) return null;

  const [publications, settings] = await Promise.all([
    ResultPublication.find({ 'rows.rollno': rollno }).sort({ semesterId: 1 }).lean(),
    getSettings()
  ]);
  const semesterIds = publications.map((p) => p.semesterId);
  const mine = publications.flatMap((p) => p.rows.filter((r) => r.rollno === rollno));
  const [semesters, subjects, schemes] = await Promise.all([
    Semester.find({ semesterId: { $in: semesterIds } }).select('semesterId name -_id').lean(),
    Subject.find({ subjectId: { $in: mine.map((r) => r.subjectId) } }).select('subjectId credits type -_id').lean(),
    ResultScheme.find({ semesterId: { $in: semesterIds } }).lean()
  ]);
  const semName = Object.fromEntries(semesters.map((s) => [s.semesterId, s.name]));
  const subMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
  const schemeMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s]));

  const results = publications.map((publication) => {
    const scheme = schemeMap[publication.semesterId] || defaultScheme(publication.semesterId);
    const passPercent = scheme.passPercent ?? 40;
    const rows = publication.rows
      .filter((r) => r.rollno === rollno)
      .map((r) => {
        const total = Number(valueOr(r.totalMarks, valueOr(r.marks, 0)));
        const max = Number(valueOr(r.maxMarks, valueOr(r.max, 100)));
        const percentage = Number(valueOr(r.percentage, max ? Math.round((total / max) * 1000) / 10 : 0));
        const pending = r.status === 'Pending External' || r.totalMarks === null || r.percentage === null;
        const graded = r.absent ? { grade: 'AB', points: 0, pass: false } : gradeFor(percentage, passPercent);
        return {
          subjectId: r.subjectId,
          name: r.subjectName || r.subjectId,
          credits: subMap[r.subjectId]?.credits || 0,
          type: subMap[r.subjectId]?.type || 'Theory',
          status: r.status || (pending ? 'Pending External' : ''),
          pending,
          parts: partsFor(r, publication, scheme, rollno),
          total,
          max,
          percentage,
          grade: r.grade || graded.grade,
          points: graded.points,
          pass: Boolean(r.passed) && !r.absent && !pending,
          absent: Boolean(r.absent),
          internal: valueOr(r.internalTotal, undefined),
          external: externalOf(r)
        };
      });
    const credits = rows.reduce((n, r) => n + r.credits, 0);
    const finalPending = rows.some((r) => r.pending) || rows.every((r) => !r.total);
    return {
      semesterId: publication.semesterId,
      semesterName: semName[publication.semesterId] || publication.semesterId,
      current: publication.semesterId === student.semesterId,
      published: true,
      scope: publication.scope,
      finalStatus: publication.scope === 'final' && !finalPending ? 'Published' : 'Pending',
      pending: finalPending,
      publishedAt: publication.publishedAt,
      version: publication.version,
      components: publication.scope === 'final' ? publication.internalSnapshot?.[rollno] || [] : [],
      subjects: rows,
      credits,
      earnedCredits: rows.filter((r) => r.pass).reduce((n, r) => n + r.credits, 0),
      sgpa: gpa(rows),
      passed: rows.length > 0 && rows.every((r) => r.pass)
    };
  });

  return {
    student: {
      rollno: student.rollno,
      name: student.name,
      enroll: student.enroll,
      courseName: student.courseName,
      semesterName: student.semesterName
    },
    institutionName: settings.institutionName,
    results,
    cgpa: gpa(results.flatMap((r) => r.subjects)),
    gradeScale: GRADE_SCALE
  };
}

/* GET /api/results/me — every semester in which this student appears in a
   published result. Students only ever see the published snapshot. */
export async function myResults(req, res) {
  try {
    const payload = await resultsPayload(req.user.identifier);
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
    const payload = await resultsPayload(req.user.identifier);
    if (!payload) return res.status(404).json({ message: 'Student not found' });
    const semesterId = req.params.semesterId || payload.results.at(-1)?.semesterId;
    const result = payload.results.find((r) => r.semesterId === semesterId);
    if (!result) return res.status(404).json({ message: 'No published result for this semester' });

    const lines = [
      { text: payload.institutionName || 'Institution', bold: true, size: 15, gap: 22 },
      { text: payload.student.courseName || '', gap: 16 },
      { text: `Statement of marks - ${result.semesterName}`, bold: true, size: 12, gap: 20 },
      { text: `Name: ${payload.student.name}    Roll number: ${payload.student.rollno}`, gap: 16 },
      { text: `Enrolment: ${payload.student.enroll || '-'}    Semester: ${result.semesterName}`, gap: 16 },
      { text: `Final result: ${result.finalStatus === 'Published' ? 'Published' : 'PENDING (external marks awaited)'}`, bold: true, gap: 20 },
      { rule: true, gap: 10 },
      { text: 'Subject          Internal      External     Total       Grade   Result', bold: true, gap: 18 }
    ];
    result.subjects.forEach((s) => {
      const internal = s.parts.find((p) => /internal/i.test(p.key));
      const external = s.parts.find((p) => /external|end/i.test(p.key));
      const internalText = s.internal === undefined ? '-' : `${s.internal}/${internal?.max ?? '-'}`;
      const externalText = s.pending || s.external === undefined ? 'pending' : `${s.external}/${external?.max ?? '-'}`;
      const totalText = s.pending ? 'pending' : `${s.total}/${s.max}`;
      const outcome = s.pending ? 'PENDING' : s.pass ? 'PASS' : 'FAIL';
      const cell = (text, width) => String(text).padEnd(width, ' ');
      lines.push({ text: `${cell(`${s.subjectId} ${s.name}`.slice(0, 28), 29)}${cell(internalText, 13)}${cell(externalText, 13)}${cell(totalText, 12)}${cell(s.absent ? 'AB' : s.grade, 8)}${outcome}`, gap: 16 });
    });
    lines.push({ rule: true, gap: 10 });
    lines.push({ text: `Total marks: ${result.subjects.reduce((n, s) => n + (s.total || 0), 0)}    SGPA: ${result.sgpa ?? '-'}    CGPA: ${payload.cgpa ?? '-'}`, bold: true, gap: 18 });
    lines.push({ text: `Published: ${result.publishedAt ? new Date(result.publishedAt).toLocaleDateString('en-IN') : '-'}    Version: ${result.version || 1}`, gap: 16 });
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

    const [subject, student] = await Promise.all([
      Subject.findOne({ subjectId }).lean(),
      Student.findOne({ rollno }).select('name -_id').lean()
    ]);
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const scheme = await schemeFor(subject.semesterId);
    const internal = await internalForStudent(rollno, subjectId, subject.semesterId, scheme);
    const total = internal.total + Number(externalMarks);
    const maxPossible = scheme.components.reduce((n, c) => n + c.max, 0);
    const percentage = maxPossible ? Math.round((total / maxPossible) * 1000) / 10 : 0;
    const graded = gradeFor(percentage, scheme.passPercent);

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
          status: 'Complete',
          ...(await setupSnapshotFor(subjectId))
        }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    res.json({
      message: 'External marks entered',
      marks: { internal: internal.total, external: Number(externalMarks), total, percentage, grade: graded.grade, status: 'Complete', _id: doc._id }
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
    const base = await schemeFor(semesterId);
    const maxMarks = base.components.reduce((n, c) => n + c.max, 0);
    const internalMax = base.components.filter((c) => /internal/i.test(c.key)).reduce((n, c) => n + c.max, 0)
      || base.components.slice(0, -1).reduce((n, c) => n + c.max, 0);
    const externalMax = base.components.filter((c) => /external|end/i.test(c.key)).reduce((n, c) => n + c.max, 0)
      || maxMarks - internalMax;

    const [students, subjects, allMarks, previous] = await Promise.all([
      Student.find({ semesterId }).select('rollno name -_id').sort({ rollno: 1 }).lean(),
      Subject.find({ semesterId }).select('subjectId name credits -_id').sort({ subjectId: 1 }).lean(),
      Marks.find({ $or: [{ semesterId }, { session: semesterId }], examType: 'Final' }).lean(),
      ResultPublication.findOne({ semesterId }).select('version -_id').lean()
    ]);
    const markMap = Object.fromEntries(allMarks.map((m) => [`${m.rollno}|${m.subjectId}`, m]));

    const rows = [];
    const internalSnapshot = {};
    const externalMap = {};
    const finalTotals = {};
    let pendingCount = 0;

    for (const st of students) {
      for (const sub of subjects) {
        const marks = markMap[`${st.rollno}|${sub.subjectId}`];
        const internal = await internalForStudent(st.rollno, sub.subjectId, semesterId, base);
        const internalTotal = internal.total;
        let external = null;
        let absent = false;
        let status = 'Pending External';
        let total = null;
        let percentage = null;
        let grade = '';
        let passed = false;

        if (marks) {
          external = marks.external === undefined || marks.external === null ? null : Number(marks.external);
          absent = Boolean(marks.absent);
          if (marks.revaluation?.status === 'Revised') {
            total = Number(marks.revisedMarks ?? internalTotal + (external ?? 0));
            percentage = Number(marks.revisedPercentage ?? 0);
            grade = marks.revisedGrade || gradeFor(percentage, base.passPercent).grade;
            passed = percentage >= (base.passPercent ?? 40);
            status = total ? 'Published' : 'Pending External';
          } else if (absent) {
            status = 'Absent';
            total = 0;
          } else if (external !== null) {
            total = internalTotal + external;
            percentage = maxMarks ? Math.round((total / maxMarks) * 1000) / 10 : 0;
            grade = gradeFor(percentage, base.passPercent).grade;
            passed = percentage >= (base.passPercent ?? 40);
            status = 'Published';
          }
        }
        if (status === 'Pending External' || (!absent && external === null)) pendingCount += 1;

        rows.push({
          rollno: st.rollno,
          name: st.name,
          subjectId: sub.subjectId,
          subjectName: sub.name,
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
            score: /internal/i.test(c.key) ? internalTotal : external
          }))
        });
        internalSnapshot[st.rollno] = internalSnapshot[st.rollno] || { totalInternal: 0, maxInternal: internalMax, components: internal.scores };
        internalSnapshot[st.rollno].totalInternal += internalTotal;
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
    const publication = await ResultPublication.findOneAndUpdate(
      { semesterId },
      {
        $set: {
          semesterId,
          scope: 'final',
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
        },
        $inc: { version: 1 }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();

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
    if (req.user.role === 'student') {
      const student = await loadStudent(rollno);
      if (!student) return res.status(404).json({ message: 'Student not found' });
      const semesters = await studentSemesters(student);
      if (!semesters.some((s) => s.semesterId === sessionId)) {
        return res.status(403).json({ message: 'This examination session is not yours' });
      }
    }

    const existing = await RevaluationRequest.findOne({ rollno, subjectId, sessionId });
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
    const query = {};
    if (sessionId) query.sessionId = sessionId;
    // Students may only see their own requests; staff sees the review queue.
    if (req.user.role === 'student') query.rollno = req.user.identifier;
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
    const { status, revisedMarks, revisedPercentage, revisedGrade, remark } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) return res.status(400).json({ message: 'Status must be Approved or Rejected' });

    const doc = await RevaluationRequest.findByIdAndUpdate(id, {
      $set: {
        status,
        reviewedBy: req.user.identifier,
        reviewedAt: new Date(),
        remark
      }
    }, { new: true, runValidators: true }).lean();

    if (status === 'Approved' && revisedMarks !== undefined) {
      // Apply revised marks to the Marks entry
      await Marks.findOneAndUpdate(
        { rollno: doc.rollno, subjectId: doc.subjectId, session: doc.sessionId, examType: 'Final' },
        {
          $set: {
            'revaluation.requested': true,
            'revaluation.status': 'Revised',
            'revisedMarks': revisedMarks,
            'revisedPercentage': revisedPercentage,
            'revisedGrade': revisedGrade
          }
        }
      );
    }

    res.json({ message: `Revaluation ${status.toLowerCase()}`, request: doc });
  } catch (error) {
    sendError(res, error, 'Could not review revaluation request');
  }
}