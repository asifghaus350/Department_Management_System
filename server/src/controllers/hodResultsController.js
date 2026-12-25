import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Student from '../models/Student.js';
import MarkSheet from '../models/MarkSheet.js';
import ResultScheme from '../models/ResultScheme.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import { defaultScheme, evaluateEntry, gpa } from '../utils/grades.js';
import { sendError } from '../utils/crud.js';
import { collegeIdQuery, collegeQuery, collegeSemesterIds, resolveCollegeId } from '../middleware/collegeScope.js';

const callerCollege = (req) => resolveCollegeId(req.collegeId ?? req.user?.collegeId);

export async function departmentResults(req, res) {
  try {
    const departmentId = req.user.departmentId;
    const semesterFilter = req.query.semesterId || '';
    const ownedSemesterIds = await collegeSemesterIds(req);
    const semesters = await Semester.find({ courseId: departmentId, semesterId: { $in: ownedSemesterIds } })
      .select('semesterId name -_id').lean();
    const semesterIds = semesters.map((s) => s.semesterId);
    const selected = semesterFilter ? semesterIds.filter((id) => id === semesterFilter) : semesterIds;

    const [students, subjects, schemes, allotments] = await Promise.all([
      Student.find({ courseId: departmentId, semesterId: { $in: selected }, collegeId: collegeQuery(req) })
        .select('rollno name semesterId section -_id').lean(),
      Subject.find({ semesterId: { $in: selected } }).select('subjectId name semesterId credits -_id').lean(),
      ResultScheme.find({ semesterId: { $in: selected } }).lean(),
      FacultySubject.find().select('facultyId subjectId -_id').lean()
    ]);
    const subjectIds = subjects.map((s) => s.subjectId);
    const realSheets = subjectIds.length
      ? await MarkSheet.find({ subjectId: { $in: subjectIds } }).lean()
      : [];
    const sheetMap = Object.fromEntries(realSheets.map((s) => [s.subjectId, s]));
    const schemeMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s]));
    const facultyMap = Object.fromEntries(
      (await Faculty.find({ collegeId: collegeIdQuery(callerCollege(req)) })
        .select('facultyId name -_id').lean()).map((f) => [f.facultyId, f.name])
    );
    const allotMap = Object.fromEntries(allotments.map((a) => [a.subjectId, a.facultyId]));

    const subjectRows = subjects.map((subject) => {
      const scheme = schemeMap[subject.semesterId] || defaultScheme(subject.semesterId);
      const sheet = sheetMap[subject.subjectId];
      const evaluated = (sheet?.entries || []).map((entry) => evaluateEntry(entry, scheme));
      const complete = evaluated.filter((e) => e.complete && !e.absent);
      const pass = complete.filter((e) => e.pass).length;
      const avg = complete.length
        ? Math.round((complete.reduce((n, e) => n + e.percentage, 0) / complete.length) * 10) / 10
        : 0;
      const facultyId = allotMap[subject.subjectId];
      return {
        subjectId: subject.subjectId,
        name: subject.name,
        semesterId: subject.semesterId,
        facultyName: facultyMap[facultyId] || 'Not allotted',
        appeared: evaluated.length,
        passed: pass,
        passPercent: evaluated.length ? Math.round((pass / evaluated.length) * 100) : 0,
        average: avg,
        submitted: !!sheet && sheet.status === 'Submitted',
        status: sheet?.status || 'No marks'
      };
    }).sort((a, b) => String(a.semesterId).localeCompare(String(b.semesterId), undefined, { numeric: true }) || a.subjectId.localeCompare(b.subjectId));

    // Student-wise summary built from each subject's evaluated entries.
    const perStudent = {};
    students.forEach((st) => { perStudent[st.rollno] = { ...st, percentages: [], points: [], failed: 0 }; });
    subjects.forEach((subject) => {
      const scheme = schemeMap[subject.semesterId] || defaultScheme(subject.semesterId);
      const entries = sheetMap[subject.subjectId]?.entries || [];
      entries.forEach((entry) => {
        const student = perStudent[entry.rollno];
        if (!student) return;
        const result = evaluateEntry(entry, scheme);
        if (result.complete && !result.absent) {
          student.percentages.push(result.percentage);
          student.points.push({ credits: Number(subject.credits) || 4, points: result.points });
        }
        if (!result.pass) student.failed++;
      });
    });
    const studentRows = Object.values(perStudent).map((st) => {
      const percentage = st.percentages.length
        ? Math.round((st.percentages.reduce((n, p) => n + p, 0) / st.percentages.length) * 10) / 10
        : 0;
      return {
        rollno: st.rollno, name: st.name, semesterId: st.semesterId, section: st.section,
        subjects: st.percentages.length, percentage, sgpa: gpa(st.points), failed: st.failed,
        status: st.failed ? 'At risk' : st.percentages.length ? 'Pass' : 'No marks'
      };
    }).sort((a, b) => b.percentage - a.percentage);

    const appeared = subjectRows.reduce((n, s) => n + s.appeared, 0);
    const passed = subjectRows.reduce((n, s) => n + s.passed, 0);

    res.json({
      semesters,
      selected: semesterFilter || '',
      summary: {
        students: students.length,
        subjects: subjects.length,
        appeared,
        passed,
        passPercent: appeared ? Math.round((passed / appeared) * 100) : 0,
        average: subjectRows.length
          ? Math.round((subjectRows.reduce((n, s) => n + s.average, 0) / subjectRows.length) * 10) / 10
          : 0,
        atRisk: studentRows.filter((s) => s.status === 'At risk').length
      },
      subjectRows,
      topStudents: studentRows.slice(0, 8),
      atRiskStudents: studentRows.filter((s) => s.status === 'At risk').slice(0, 8)
    });
  } catch (error) {
    sendError(res, error, 'Could not load department results');
  }
}
