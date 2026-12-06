import ResultScheme from '../models/ResultScheme.js';
import Mark from '../models/Marks.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import FacultySubject from '../models/FacultySubject.js';
import ResultPublication from '../models/ResultPublication.js';
import RevaluationRequest from '../models/RevaluationRequest.js';
import Notification from '../models/Notification.js';
import { defaultScheme, evaluateEntry, gpa, gradeFor, GRADE_SCALE } from '../utils/grades.js';
import { getSettings } from '../utils/settings.js';
import { loadStudent } from './studentPortalController.js';
import { sendError } from '../utils/crud.js';

async function schemeFor(semesterId) {
  return (await ResultScheme.findOne({ semesterId }).lean()) || defaultScheme(semesterId);
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'part';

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
      Marks.find({ semesterId }).lean()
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
      Marks.find({ subjectId: { $in: ids } }).select('subjectId status entries.rollno').lean()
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
      Marks.findOne({ subjectId }).lean(),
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
    const existing = await Marks.findOne({ subjectId });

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

    const doc = await Marks.findOneAndUpdate(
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

/* POST /api/marks/:subjectId/unlock (admin) */
export async function unlockMarkSheet(req, res) {
  try {
    const doc = await Marks.findOneAndUpdate(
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

/* GET /api/results/me — every semester in which this student appears in a
   published result. Students only ever see the published snapshot. */
export async function myResults(req, res) {
  try {
    const rollno = req.user.identifier;
    const student = await loadStudent(rollno);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const [publications, settings] = await Promise.all([
      ResultPublication.find({ 'rows.rollno': rollno }).sort({ semesterId: 1 }).lean(),
      getSettings()
    ]);
    const semesterIds = publications.map((p) => p.semesterId);
    const mine = publications.flatMap((p) => p.rows.filter((r) => r.rollno === rollno));
    const [semesters, subjects, schemes] = await Promise.all([
      Semester.find({ semesterId: { $in: semesterIds } }).select('semesterId name -_id').lean(),
      Subject.find({ subjectId: { $in: mine.map((r) => r.subjectId) } }).select('subjectId credits type -_id').lean(),
      ResultScheme.find({ semesterId: { $in: semesterIds } }).select('semesterId passPercent -_id').lean()
    ]);
    const semName = Object.fromEntries(semesters.map((s) => [s.semesterId, s.name]));
    const subMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    const passMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s.passPercent]));

    const results = publications.map((publication) => {
      const rows = publication.rows
        .filter((r) => r.rollno === rollno)
        .map((r) => {
          const graded = r.absent ? { grade: 'AB', points: 0, pass: false } : gradeFor(r.percentage || 0, passMap[publication.semesterId] ?? 40);
          return {
            subjectId: r.subjectId,
            name: r.subjectName || r.subjectId,
            credits: subMap[r.subjectId]?.credits || 0,
            type: subMap[r.subjectId]?.type || 'Theory',
            parts: [],
            total: r.totalMarks,
            max: r.maxMarks,
            percentage: r.percentage,
            grade: r.grade || graded.grade,
            points: graded.points,
            pass: Boolean(r.passed) && !r.absent,
            absent: Boolean(r.absent),
            internal: r.internalTotal,
            external: r.externalMarks?.marks || 0
          };
        });
      const credits = rows.reduce((n, r) => n + r.credits, 0);
      return {
        semesterId: publication.semesterId,
        semesterName: semName[publication.semesterId] || publication.semesterId,
        current: publication.semesterId === student.semesterId,
        published: true,
        scope: publication.scope,
        publishedAt: publication.publishedAt,
        version: publication.version,
        components: publication.scope === 'final' ? publication.internalSnapshot[rollno] || {} : [],
        subjects: rows,
        credits,
        earnedCredits: rows.filter((r) => r.pass).reduce((n, r) => n + r.credits, 0),
        sgpa: gpa(rows),
        passed: rows.length > 0 && rows.every((r) => r.pass)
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
      results,
      cgpa: gpa(results.flatMap((r) => r.subjects)),
      gradeScale: GRADE_SCALE
    });
  } catch (error) {
    sendError(res, error, 'Could not load results');
  }
}

/* ---------------- External marks entry (Exam Cell) ---------------- */

/* POST /api/results/external-marks { sessionId, rollno, subjectId, externalMarks } */
export async function enterExternalMarks(req, res) {
  try {
    const { sessionId, rollno, subjectId, externalMarks } = req.body;
    if (!sessionId || !rollno || !subjectId || externalMarks === undefined) return res.status(400).json({ message: 'Session, rollno, subjectId and externalMarks are required' });

    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });

    const scheme = await schemeFor(subject.semesterId);

    // Update or create Marks entry with external marks
    const doc = await Marks.findOneAndUpdate(
      { rollno, subjectId, session: sessionId, examType: 'Final' },
      {
        $set: {
          external: externalMarks,
          status: 'Pending External'
        }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    // Compute total = internal + external
    const marksDoc = await Marks.findOne({ rollno, subjectId, session: sessionId, examType: 'Final' }).lean();
    const internalMarks = marksDoc.internal || new Map();
    const internalTotal = Array.from(internalMarks.values()).reduce((sum, val) => sum + (val || 0), 0);
    const total = internalTotal + externalMarks;

    // Calculate percentage and grade based on scheme
    const maxPossible = scheme.components.reduce((n, c) => n + c.max, 0);
    const percentage = maxPossible ? Math.round((total / maxPossible) * 1000) / 10 : 0;
    const graded = gradeFor(percentage, scheme.passPercent);

    // Update the Marks document with computed values
    await Marks.findOneAndUpdate(
      { rollno, subjectId, session: sessionId, examType: 'Final' },
      {
        $set: {
          totalMarks: total,
          percentage,
          grade: graded.grade,
          status: total > 0 ? 'Complete' : 'Pending External'
        }
      }
    );

    res.json({ message: 'External marks entered', marks: { total, percentage, grade: graded.grade, status: 'Complete' } });
  } catch (error) {
    sendError(res, error, 'Could not enter external marks');
  }
}

/* POST /api/results/finalize/:semesterId { reason } */
export async function finalizeResults(req, res) {
  try {
    const { semesterId } = req.params;
    const { reason } = req.body;
    const base = await schemeFor(semesterId);

    const students = await Student.find({ semesterId }).select('rollno name -_id').lean();
    const subjects = await Subject.find({ semesterId }).select('subjectId name credits -_id').lean();
    const allMarks = await Marks.find({ session: semesterId, examType: 'Final' }).lean();

    // Build per-student, per-subject result rows
    const rows = [];
    students.forEach((st) => {
      const studentRows = [];
      subjects.forEach((sub) => {
        const marks = allMarks.find((m) => m.rollno === st.rollno && m.subjectId === sub.subjectId);
        let total = 0, external = 0, internalTotal = 0, percentage = 0, grade = '';
        let status = 'Entered';
        let absen = false;

        if (marks) {
          const internalMarks = marks.internal || new Map();
          internalTotal = Array.from(internalMarks.values()).reduce((sum, val) => sum + (val || 0), 0);
          external = marks.external || 0;
          total = internalTotal + external;
          status = marks.status || 'Entered';

          if (marks.absent) {
            absen = true;
            status = 'Absent';
          } else if (marks.revaluation.status === 'Revised') {
            total = marks.revisedMarks || total;
            percentage = marks.revisedPercentage || percentage;
            grade = marks.revisedGrade || grade;
          } else {
            const maxPossible = base.components.reduce((n, c) => n + c.max, 0);
            percentage = maxPossible ? Math.round((total / maxPossible) * 1000) / 10 : 0;
            const graded = gradeFor(percentage, base.passPercent);
            grade = graded.grade;
          }
        }

        studentRows.push({
          subjectId: sub.subjectId,
          name: sub.name,
          credits: sub.credits || 0,
          internal: internalTotal,
          external,
          total,
          max: base.components.reduce((n, c) => n + c.max, 0),
          percentage: percentage || null,
          grade: grade || '',
          status,
          absent: absen
        });
      });
      rows.push({ rollno: st.rollno, name: st.name, subjectRows: studentRows });
    });

    // Create publication snapshot
    await ResultPublication.findOneAndUpdate(
      { semesterId },
      {
        $set: {
          scope: 'final',
          published: true,
          publishedAt: new Date(),
          publishedBy: req.user.identifier,
          internalSnapshot: {},
          externalMarks: {},
          finalTotals: {}
        },
        $inc: { version: 1 }
      },
      { new: true, upsert: true }
    );

    res.json({ message: 'Final results published', publication: { semesterId, version: 1 }, rows });
  } catch (error) {
    sendError(res, error, 'Could not finalize results');
  }
}

/* ---------------- Revaluation requests ---------------- */

/* POST /api/results/revaluation-request — student applies for revaluation */
export async function applyRevaluation(req, res) {
  try {
    const { rollno, subjectId, sessionId, reason, components } = req.body;
    if (!rollno || !subjectId || !sessionId || !reason) return res.status(400).json({ message: 'rollno, subjectId, sessionId and reason are required' });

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