import Feedback from '../models/Feedback.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import { activeOn } from '../services/assignmentScope.js';
import { sendError } from '../utils/crud.js';
import { enrolledSubjects } from '../utils/enrolment.js';
import { collegeIdQuery, collegeOwns, collegeQuery, requestCollegeFilter } from '../middleware/collegeScope.js';

// Faculty who teach this student now: an Approved, currently effective
// allocation for one of the student's enrolled subjects, in the student's
// semester and college, for the student's section (or every section). A legacy
// FacultySubject grant counts only when that faculty has no allocation at all
// for the subject (same rule as scopeFor). Returns [{ facultyId, name, subjects }].
async function teachersOf(rollno) {
  const student = await Student.findOne({ rollno }).select('rollno name semesterId section collegeId -_id').lean();
  if (!student) return { student: null, teachers: [] };
  const subjects = await enrolledSubjects(student);
  const names = Object.fromEntries(subjects.map((x) => [x.subjectId, x.name]));
  const subjectIds = subjects.map((x) => x.subjectId);
  const [allAllocations, legacy] = await Promise.all([
    TeachingAllocation.find({ subjectId: { $in: subjectIds } })
      .select('facultyId subjectId semesterId collegeId section status startDate endDate -_id').lean(),
    FacultySubject.find({ subjectId: { $in: subjectIds } }).select('facultyId subjectId semesterId -_id').lean()
  ]);
  const now = new Date();
  const allocations = allAllocations.filter((a) => a.status === 'Approved' && activeOn(a, now)
    && a.semesterId === student.semesterId && collegeOwns(student.collegeId, a.collegeId)
    && (!a.section || a.section === (student.section || '')));
  legacy.forEach((l) => {
    const hasAllocation = allAllocations.some((a) => a.facultyId === l.facultyId && a.subjectId === l.subjectId);
    if (!hasAllocation && (!l.semesterId || l.semesterId === student.semesterId)) allocations.push(l);
  });
  const faculty = await Faculty.find({
    facultyId: { $in: [...new Set(allocations.map((a) => a.facultyId))] },
    collegeId: collegeIdQuery(student.collegeId)
  }).select('facultyId name departmentId -_id').sort({ name: 1 }).lean();
  const teachers = faculty.map((f) => {
    const ids = [...new Set(allocations.filter((a) => a.facultyId === f.facultyId).map((a) => a.subjectId))];
    return { ...f, subjects: ids.map((subjectId) => ({ subjectId, name: names[subjectId] || subjectId })) };
  });
  return { student, teachers };
}

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null;
};

export async function saveFeedback(req, res) {
  try {
    const { facultyId, subjectId, teaching, clarity, punctuality, communication, comments } = req.body;
    const ratings = {
      teaching: num(teaching), clarity: num(clarity),
      punctuality: num(punctuality), communication: num(communication)
    };
    if (!facultyId || Object.values(ratings).some((v) => v === null)) {
      return res.status(400).json({ message: 'Faculty and all four ratings (1–5) are required' });
    }
    // A student may rate only a teacher who teaches them, and only for a
    // subject that teacher teaches them (or "General").
    const { student, teachers } = await teachersOf(req.user.identifier);
    const faculty = teachers.find((t) => t.facultyId === facultyId);
    if (!faculty) return res.status(403).json({ message: 'You can give feedback only to faculty who teach you', code: 'NOT_YOUR_TEACHER' });
    if (subjectId && !faculty.subjects.some((x) => x.subjectId === subjectId)) {
      return res.status(400).json({ message: 'This faculty member does not teach you that subject', code: 'SUBJECT_MISMATCH' });
    }

    const doc = await Feedback.findOneAndUpdate(
      { studentRollno: req.user.identifier, facultyId, subjectId: subjectId || '' },
      {
        $set: {
          studentRollno: req.user.identifier,
          studentName: student?.name || req.user.name,
          collegeId: student?.collegeId || req.collegeId || 'MAIN',
          facultyId,
          facultyName: faculty.name,
          subjectId: subjectId || '',
          semesterId: student?.semesterId || '',
          ...ratings,
          comments: String(comments || '').trim()
        }
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save feedback');
  }
}

export async function facultyForFeedback(req, res) {
  try {
    if (req.user.role === 'student') return res.json((await teachersOf(req.user.identifier)).teachers);
    // Staff only see faculty of their own college (HA3).
    const query = { collegeId: collegeQuery(req), ...(req.user.role === 'hod' ? { departmentId: req.user.departmentId } : {}) };
    res.json(await Faculty.find(query).select('facultyId name departmentId -_id').sort({ name: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch faculty list');
  }
}

export async function listFeedback(req, res) {
  try {
    // Everyone but the student who wrote it sees only their own college's
    // feedback (HA3); faculty and HOD keep their narrower rules on top.
    const query = req.user.role === 'student' ? {} : await requestCollegeFilter(req, 'studentRollno');
    if (req.user.role === 'student') query.studentRollno = req.user.identifier;
    else if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') {
      const faculty = await Faculty.find({ departmentId: req.user.departmentId, collegeId: collegeQuery(req) }).select('facultyId -_id').lean();
      query.facultyId = { $in: faculty.map((f) => f.facultyId) };
    }
    res.json(await Feedback.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch feedback');
  }
}

export async function feedbackSummary(req, res) {
  try {
    const query = await requestCollegeFilter(req, 'studentRollno');
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') {
      const faculty = await Faculty.find({ departmentId: req.user.departmentId, collegeId: collegeQuery(req) }).select('facultyId -_id').lean();
      query.facultyId = { $in: faculty.map((f) => f.facultyId) };
    }
    const rows = await Feedback.find(query).lean();
    const groups = {};
    rows.forEach((row) => {
      const key = row.facultyId;
      (groups[key] ||= { facultyId: key, facultyName: row.facultyName, count: 0, teaching: 0, clarity: 0, punctuality: 0, communication: 0 }).count++;
      ['teaching', 'clarity', 'punctuality', 'communication'].forEach((k) => { groups[key][k] += Number(row[k]) || 0; });
    });
    const summary = Object.values(groups).map((g) => {
      const avg = (key) => g.count ? Math.round((g[key] / g.count) * 10) / 10 : 0;
      return {
        ...g,
        teaching: avg('teaching'), clarity: avg('clarity'),
        punctuality: avg('punctuality'), communication: avg('communication'),
        overall: Math.round(((avg('teaching') + avg('clarity') + avg('punctuality') + avg('communication')) / 4) * 10) / 10
      };
    }).sort((a, b) => b.overall - a.overall);
    res.json(summary);
  } catch (error) {
    sendError(res, error, 'Could not build feedback summary');
  }
}
