import Student from '../models/Student.js';
import Attendance from '../models/Attendance.js';
import Exam from '../models/Exam.js';
import AdmitOverride from '../models/AdmitOverride.js';
import { attendanceFor } from '../utils/attendancePolicy.js';
import { enrolledSubjectsFor, enrolledSubjects } from '../utils/enrolment.js';
import { studentExamVisibility } from './studentExamController.js';
import { feeStatusFor } from '../utils/fees.js';
import { getSettings, updateSettings } from '../utils/settings.js';
import { loadStudent, BLOCKED_STATUSES } from './studentPortalController.js';
import AdmitCard from '../models/AdmitCard.js';
import { sendError } from '../utils/crud.js';
import {
  assertAcademicCollege, collegeIdQuery, collegeQuery, resolveCollegeId
} from '../middleware/collegeScope.js';

// Works out admit-card eligibility for a list of students (all from any semesters).
export async function eligibilityFor(students, settings, college) {
  const rollnos = students.map((s) => s.rollno);
  const studentQuery = college ? { collegeId: collegeIdQuery(college) } : {};
  const full = settings.admitRequireAttendance
    ? await Student.find({ rollno: { $in: rollnos }, ...studentQuery })
      .select('rollno semesterId section labGroup enrolledOn -_id').lean()
    : [];
  const [subjectsOf, fees, overrides, enrolment] = await Promise.all([
    enrolledSubjectsFor(students),
    settings.admitRequireFees ? feeStatusFor(students) : {},
    AdmitOverride.find({ rollno: { $in: rollnos } }).lean(),
    // Read from the database: callers often pass students without this field.
    Student.find({ rollno: { $in: rollnos }, ...studentQuery }).select('rollno enrolmentStatus -_id').lean()
  ]);
  const enrolmentOf = Object.fromEntries(enrolment.map((s) => [s.rollno, s.enrolmentStatus || 'Active']));
  const attendanceMap = settings.admitRequireAttendance ? await attendanceFor(full, subjectsOf, settings) : {};

  return students.map((st) => {
    const reasons = [];
    // X4: a suspended, detained, withdrawn or graduated student is never
    // eligible. Unlike fees and attendance, an override does not lift this;
    // the student's enrolment has to be restored first.
    const enrolmentStatus = enrolmentOf[st.rollno] || st.enrolmentStatus || 'Active';
    const blocked = BLOCKED_STATUSES.includes(enrolmentStatus);
    if (blocked) reasons.push(`Enrolment is ${enrolmentStatus.toLowerCase()}`);
    let attendance = null;
    if (settings.admitRequireAttendance) {
      const summary = attendanceMap[st.rollno]?.summary || { overall: { percentage: null }, subjects: [] };
      attendance = summary.overall.percentage;
      const short = summary.subjects.filter((s) => s.short);
      if (short.length) {
        reasons.push(`Attendance below ${settings.minAttendance}% in ${short.map((s) => `${s.subjectName} (${s.percentage}%)`).join(', ')}`);
      }
    }
    let feeBalance = null;
    if (settings.admitRequireFees) {
      const fee = fees[st.rollno];
      feeBalance = fee?.balance ?? 0;
      if (fee?.configured && fee.balance > 0) reasons.push(`Fee of Rs ${fee.balance.toLocaleString('en-IN')} is pending`);
    }
    const override = overrides.find((o) => o.rollno === st.rollno && o.semesterId === st.semesterId) || null;
    return {
      rollno: st.rollno,
      name: st.name,
      semesterId: st.semesterId,
      courseId: st.courseId,
      attendance,
      feeBalance,
      reasons,
      override,
      blocked,
      enrolmentStatus,
      eligible: !blocked && (reasons.length === 0 || Boolean(override))
    };
  });
}

// GET /api/admit/settings  & PUT
export async function getAdmitSettings(req, res) {
  try {
    res.json(await getSettings());
  } catch (error) {
    sendError(res, error, 'Could not load settings');
  }
}

export async function saveAdmitSettings(req, res) {
  try {
    res.json(await updateSettings(req.body));
  } catch (error) {
    sendError(res, error, 'Could not save settings');
  }
}

// GET /api/admit/eligibility?courseId=&semesterId=
export async function eligibilityList(req, res) {
  try {
    if (req.query.courseId) await assertAcademicCollege(req, 'course', req.query.courseId, 'Course');
    if (req.query.semesterId) await assertAcademicCollege(req, 'semester', req.query.semesterId, 'Semester');
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    const query = { collegeId: collegeIdQuery(college) };
    if (req.query.courseId) query.courseId = req.query.courseId;
    if (req.query.semesterId) query.semesterId = req.query.semesterId;
    const [students, settings] = await Promise.all([
      Student.find(query).select('rollno name courseId semesterId -_id').sort({ rollno: 1 }).lean(),
      getSettings()
    ]);
    const rows = await eligibilityFor(students, settings, college);
    res.json({
      settings,
      rows,
      summary: {
        total: rows.length,
        eligible: rows.filter((r) => r.eligible).length,
        blocked: rows.filter((r) => !r.eligible).length,
        overridden: rows.filter((r) => r.override).length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load eligibility');
  }
}

// POST /api/admit/override { rollno, reason }
export async function addOverride(req, res) {
  try {
    const { rollno, reason } = req.body;
    if (!rollno || !reason?.trim()) return res.status(400).json({ message: 'Roll number and reason are required' });
    const college = await assertAcademicCollege(req, 'student', rollno, 'Student');
    const student = await Student.findOne({ rollno, collegeId: collegeIdQuery(college) }).lean();
    if (!student?.semesterId) return res.status(404).json({ message: 'Student or semester not found' });
    const doc = await AdmitOverride.findOneAndUpdate(
      { rollno, semesterId: student.semesterId },
      { $set: { reason: reason.trim(), allowedBy: req.user.identifier } },
      { new: true, upsert: true }
    ).lean();
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save override');
  }
}

// DELETE /api/admit/override/:rollno
export async function removeOverride(req, res) {
  try {
    const college = await assertAcademicCollege(req, 'student', req.params.rollno, 'Student');
    const student = await Student.findOne({ rollno: req.params.rollno, collegeId: collegeIdQuery(college) }).lean();
    if (!student?.semesterId) return res.status(404).json({ message: 'Student or semester not found' });
    await AdmitOverride.deleteOne({ rollno: req.params.rollno, semesterId: student.semesterId });
    res.json({ message: 'Override removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove override');
  }
}

// GET /api/admit/me — student's admit card (or why it is blocked)
export async function myAdmitCard(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const settings = await getSettings();
    const [status] = await eligibilityFor([student], settings, resolveCollegeId(req.collegeId ?? req.user?.collegeId));
    // B17: the same gates as the admit card itself. A suspended, detained,
    // withdrawn or graduated student gets no card, and a paper of an exam
    // session is listed only once the Exam Cell has issued this student's card
    // for that session (approved exam form, eligibility checked at issue).
    // eligibilityFor already lists the enrolment reason (X4).
    const blocked = status.blocked;
    const reasons = status.reasons;
    const issuedSessions = await AdmitCard.distinct('sessionId', { rollno: student.rollno, status: { $in: ['Available', 'Reissued'] } });
    // Only papers of the student's own subjects (approved electives, not the
    // whole elective list) and only of exam sessions whose date sheet is
    // published, the same rule as the Exams page (MA7).
    const subjects = await enrolledSubjects(student);
    const { filter: visiblePapers } = await studentExamVisibility(student);
    const exams = (await Exam.find({ subjectId: { $in: subjects.map((s) => s.subjectId) }, ...visiblePapers }).sort({ date: 1 }).lean())
      .filter((e) => !e.sessionId || issuedSessions.includes(e.sessionId));
    const names = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
    const released = !settings.admitReleaseDate || new Date(settings.admitReleaseDate) <= new Date();

    res.json({
      released,
      releaseDate: settings.admitReleaseDate,
      eligible: status.eligible && !blocked,
      reasons,
      overridden: Boolean(status.override),
      examTitle: settings.examTitle,
      institutionName: settings.institutionName,
      student: {
        rollno: student.rollno,
        name: student.name,
        enroll: student.enroll,
        photo: student.photo,
        dob: student.dob,
        courseName: student.courseName,
        semesterName: student.semesterName
      },
      // The card itself is only sent when the student may download it.
      exams: released && status.eligible && !blocked
        ? exams.map((e) => ({ ...e, subjectName: names[e.subjectId] || e.subjectName || e.subjectId }))
        : []
    });
  } catch (error) {
    sendError(res, error, 'Could not load admit card');
  }
}
