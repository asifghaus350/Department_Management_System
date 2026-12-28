import Course from '../models/Course.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import Exam from '../models/Exam.js';
import Student from '../models/Student.js';
import { crudHandlers, sendError } from '../utils/crud.js';
import { collegeIdQuery, resolveCollegeId, DEFAULT_COLLEGE } from '../middleware/collegeScope.js';
import { studentExamVisibility } from './studentExamController.js';

export const courses = crudHandlers(Course, 'courseId');
export const semesters = crudHandlers(Semester, 'semesterId');
export const subjects = crudHandlers(Subject, 'subjectId');
export const exams = crudHandlers(Exam, 'subjectId');

// Semester and Subject carry no collegeId of their own: they belong to a
// college through Semester.courseId -> Course.collegeId. Resolve the caller's
// course and semester ids so catalog reads and writes stay inside one college.
// Legacy MAIN rows without a course/semester link remain visible to MAIN only.
async function collegeCatalogIds(req) {
  const collegeId = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
  const isMain = collegeId === DEFAULT_COLLEGE;
  const courseIds = (await Course.find({ collegeId: collegeIdQuery(collegeId) }).select('courseId -_id').lean())
    .map((c) => c.courseId);
  const courseFilter = isMain ? { $in: [...courseIds, '', null] } : { $in: courseIds };
  const semesterIds = (await Semester.find({ courseId: courseFilter }).select('semesterId -_id').lean())
    .map((s) => s.semesterId);
  const semesterFilter = isMain ? { $in: [...semesterIds, '', null] } : { $in: semesterIds };
  return { courseIds, semesterIds, courseFilter, semesterFilter, isMain };
}

// Middleware for the generic semester CRUD routes (crudHandlers honours
// req.scopeFilter on list/update/delete).
export async function scopeSemesters(req, res, next) {
  try {
    const ids = await collegeCatalogIds(req);
    req.scopeFilter = { ...(req.scopeFilter || {}), courseId: ids.courseFilter };
    if ((req.method === 'POST' || req.method === 'PUT') && req.body?.courseId !== undefined
      && !ids.courseIds.includes(req.body.courseId) && !(ids.isMain && !req.body.courseId)) {
      return res.status(403).json({ message: 'Course is outside your college' });
    }
    next();
  } catch (error) {
    sendError(res, error, 'Could not resolve college scope');
  }
}

export async function scopeSubjects(req, res, next) {
  try {
    const ids = await collegeCatalogIds(req);
    req.scopeFilter = { ...(req.scopeFilter || {}), semesterId: ids.semesterFilter };
    if ((req.method === 'POST' || req.method === 'PUT') && req.body?.semesterId !== undefined
      && !ids.semesterIds.includes(req.body.semesterId) && !(ids.isMain && !req.body.semesterId)) {
      return res.status(403).json({ message: 'Semester is outside your college' });
    }
    next();
  } catch (error) {
    sendError(res, error, 'Could not resolve college scope');
  }
}

export async function listSubjects(req, res) {
  try {
    const { semesterFilter } = await collegeCatalogIds(req);
    let query = { semesterId: semesterFilter };
    if (req.user.role === 'hod') {
      const semesters = await Semester.find({ courseId: req.user.departmentId })
        .select('semesterId -_id')
        .lean();
      const own = new Set(semesterFilter.$in);
      query = { semesterId: { $in: semesters.map((s) => s.semesterId).filter((id) => own.has(id)) } };
    }
    res.json(await Subject.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch subjects');
  }
}

// Students only see the date sheet of their own semester's subjects, and only
// papers whose session date sheet has been published.
export async function listExams(req, res) {
  try {
    if (req.user.role === 'student') {
      const student = await Student.findOne({ rollno: req.user.identifier }).lean();
      if (!student) return res.json([]);
      const { sessionIds, filter } = await studentExamVisibility(student);
      if (req.query.sessionId) {
        // A session the student cannot see looks the same as an empty one.
        if (!sessionIds.includes(String(req.query.sessionId))) return res.json([]);
        return res.json(await Exam.find({ sessionId: String(req.query.sessionId) }).sort({ date: 1 }).lean());
      }
      const own = await Subject.find({ semesterId: student.semesterId }).select('subjectId -_id').lean();
      return res.json(await Exam.find({ subjectId: { $in: own.map((s) => s.subjectId) }, ...filter }).sort({ date: 1 }).lean());
    }
    const query = {};
    if (req.query.sessionId) {
      query.sessionId = req.query.sessionId;
    } else if (req.query.semesterId) {
      const own = await Subject.find({ semesterId: req.query.semesterId }).select('subjectId -_id').lean();
      query.subjectId = { $in: own.map((s) => s.subjectId) };
    }
    res.json(await Exam.find(query).sort({ date: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch exams');
  }
}
