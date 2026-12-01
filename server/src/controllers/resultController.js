import ResultScheme from '../models/ResultScheme.js';
import MarkSheet from '../models/MarkSheet.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import FacultySubject from '../models/FacultySubject.js';
import { defaultScheme, evaluateEntry, gpa, GRADE_SCALE } from '../utils/grades.js';
import { getSettings } from '../utils/settings.js';
import { loadStudent } from './studentPortalController.js';
import { sendError } from '../utils/crud.js';

async function schemeFor(semesterId) {
  return (await ResultScheme.findOne({ semesterId }).lean()) || defaultScheme(semesterId);
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'part';

/* ---------------- Scheme + publishing (admin) ---------------- */

// GET /api/results/scheme/:semesterId
export async function getScheme(req, res) {
  try {
    res.json({ ...(await schemeFor(req.params.semesterId)), gradeScale: GRADE_SCALE });
  } catch (error) {
    sendError(res, error, 'Could not load scheme');
  }
}

// PUT /api/results/scheme/:semesterId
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

// GET /api/results/overview?semesterId=  — which subjects have marks, who is pending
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

// POST /api/results/publish/:semesterId { published: true|false }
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
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update publishing');
  }
}

/* ---------------- Marks entry (faculty, admin) ---------------- */

async function canEdit(user, subjectId) {
  if (user.role === 'admin') return true;
  if (user.role !== 'faculty') return false;
  return Boolean(await FacultySubject.exists({ facultyId: user.identifier, subjectId }));
}

// GET /api/marks/subjects — faculty: allotted subjects with sheet status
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

// GET /api/marks/:subjectId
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

// PUT /api/marks/:subjectId { entries: [{rollno, scores, absent}], submit }
export async function saveMarkSheet(req, res) {
  try {
    const { subjectId } = req.params;
    if (!(await canEdit(req.user, subjectId))) return res.status(403).json({ message: 'This subject is not allotted to you' });
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const scheme = await schemeFor(subject.semesterId);
    const existing = await MarkSheet.findOne({ subjectId });
    if (req.user.role !== 'admin') {
      if (scheme.published) return res.status(409).json({ message: 'Results are published. Ask the admin to make changes.' });
      if (existing?.status === 'Submitted') return res.status(409).json({ message: 'Marks already submitted. Ask the admin to unlock.' });
    }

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
      // Every student of the semester must have complete marks (or be marked absent).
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

    const doc = await MarkSheet.findOneAndUpdate(
      { subjectId },
      {
        $set: {
          semesterId: subject.semesterId,
          entries,
          updatedBy: req.user.identifier,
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

// POST /api/marks/:subjectId/unlock (admin)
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

// GET /api/results/me
export async function myResults(req, res) {
  try {
    const rollno = req.user.identifier;
    const student = await loadStudent(rollno);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    // Only show marks if internal results are published for the student's semester — otherwise show empty
    // Student should only see published results, not draft/submitted marks
    const semesterId = student.semesterId;
    const schemes = await ResultScheme.find({ semesterId }).lean();
    const isPublished = schemes.some((s) => s.published || s.internalPublished);
    // If results not published, return empty result set (student should only see published results)
    if (!isPublished) {
      return res.json({
        student: {
          rollno: student.rollno,
          name: student.name,
          enroll: student.enroll,
          courseName: student.courseName,
          semesterName: student.semesterName
        },
        institutionName: settings.institutionName,
        results: [],
        cgpa: 0,
        gradeScale: GRADE_SCALE
      });
    }
    // Results are published — fetch marks and schemes
    const semesters = await Semester.find({ semesterId }).lean();
    const subjects = await Subject.find({ semesterId }).sort({ subjectId: 1 }).lean();
    const sheets = await MarkSheet.find({ 'entries.rollno': rollno, status: 'Submitted' }).lean();
    const schemeMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s]));
    const subMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    const semMap = Object.fromEntries(semesters.map((s) => [s.semesterId, s]));

    const rows = sheets.map((sheet) => {
      const entry = sheet.entries.find((e) => e.rollno === rollno);
      const subject = subMap[sheet.subjectId] || { name: sheet.subjectId, credits: 0 };
      return {
        subjectId: sheet.subjectId,
        name: subject.name,
        credits: subject.credits || 0,
        type: subject.type || 'Theory',
        ...evaluateEntry(entry, schemeMap[semesterId] || defaultScheme(semesterId).components[0] ? { components: schemeMap[semesterId]?.components || defaultScheme(semesterId).components } : {}),
        // Simplified: just return entry data
      };
    });

    // Build result object for the single semester
    const subjectEntries = sheets.filter((sheet) => sheet.entries.some((e) => e.rollno === rollno));
    const resultRows = subjectEntries.map((sheet) => {
      const entry = sheet.entries.find((e) => e.rollno === rollno);
      const subject = subMap[sheet.subjectId] || { name: sheet.subjectId, credits: 0 };
      const max = (schemeMap[semesterId]?.components || []).reduce((n, c) => n + c.max, 0);
      const total = Object.values(entry?.scores || {}).reduce((n, v) => n + (Number(v) || 0), 0);
      const percentage = max ? Math.round((total / max) * 1000) / 10 : 0;
      const grade = percentage >= 90 ? 'O' : percentage >= 80 ? 'A+' : percentage >= 70 ? 'A' : percentage >= 60 ? 'B+' : percentage >= 50 ? 'B' : percentage >= 40 ? 'P' : 'F';
      return {
        subjectId: sheet.subjectId,
        name: subject.name,
        marks: total,
        max,
        percentage,
        grade,
        passed: percentage >= 40 && !entry.absent,
        absent: Boolean(entry.absent)
      };
    });

    res.json({
      student: {
        rollno: student.rollno,
        name: student.name,
        enroll: student.enroll,
        courseName: student.courseName,
        semesterName: student.semesterName
      },
      institutionName: settings.institutionName,
      results: [{
        semesterId,
        semesterName: semMap[semesterId]?.name || semesterId,
        published: true,
        publishedAt: new Date(),
        subjects: resultRows
      }],
      cgpa: 0,
      gradeScale: GRADE_SCALE
    });
  } catch (error) {
    sendError(res, error, 'Could not load results');
  }
}
