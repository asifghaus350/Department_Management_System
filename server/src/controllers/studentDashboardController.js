import Assignment from '../models/Assignment.js';
import { collegeQuery } from '../middleware/collegeScope.js';
import Exam from '../models/Exam.js';
import Event from '../models/Event.js';
import Announcement from '../models/Announcement.js';
import { attendanceFor } from '../utils/attendancePolicy.js';
import { enrolledSubjects } from '../utils/enrolment.js';
import { feeStatusFor } from '../utils/fees.js';
import { getSettings } from '../utils/settings.js';
import { buildSchedule, nextSession, ymd, DAY_KEYS } from '../utils/schedule.js';
import { sendError } from '../utils/crud.js';
import { loadStudent, placementFor, collectRequests } from './studentPortalController.js';
import ExamSession from '../models/ExamSession.js';
import ExamRegistration from '../models/ExamRegistration.js';
import { admitStateFor, studentExamVisibility, eligiblePapers } from './studentExamController.js';
import { audienceFilter } from './announcementController.js';
import { eventAudienceQuery } from './eventController.js';
import { resultsPayload } from './resultController.js';
import { endOfAcademicDay } from '../utils/academicTime.js';
import { syncLateRecipients } from './assignmentController.js';

// Each widget loads on its own: a failure in one shows "could not load" in that
// card instead of breaking the whole dashboard.
async function widget(name, fn) {
  try {
    return { ok: true, ...(await fn()) };
  } catch (error) {
    console.error(`Student dashboard widget "${name}" failed:`, error.message);
    return { ok: false, error: 'Could not load this section. Please try again.' };
  }
}

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

// GET /api/dashboard/student
export async function studentDashboard(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const [subjects, settings] = await Promise.all([enrolledSubjects(student), getSettings()]);
    const subjectIds = subjects.map((s) => s.subjectId);
    const names = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
    const now = new Date();
    const today = startOfToday();

    const [schedule, attendance, assignments, exams, fees, admit, result, requests, announcements, events] = await Promise.all([
      widget('schedule', async () => {
        const data = await buildSchedule(placementFor(student, student.semesterId), { from: today, days: 8, collegeId: req.collegeId, rollno: student.rollno });
        const todayKey = ymd(now);
        return {
          published: data.published,
          pending: data.pending,
          today: data.sessions.filter((s) => s.date === todayKey),
          next: nextSession(data.sessions, now)
        };
      }),

      widget('attendance', async () => {
        const { summary } = (await attendanceFor([student], () => subjects, settings))[student.rollno];
        const withData = summary.subjects.filter((s) => s.total > 0);
        return {
          threshold: summary.threshold,
          hasData: withData.length > 0,
          // Class-count weighted, the same figure the Attendance page shows (C2).
          average: withData.length ? summary.overall.percentage : null,
          subjects: summary.subjects,
          short: summary.subjects.filter((s) => s.short)
        };
      }),

      widget('assignments', async () => {
        await syncLateRecipients(student);
        // X14: only this semester's work is pending; an earlier semester's
        // unsubmitted assignment stays on the Assignments page as history.
        // A legacy row without a semester counts when its subject is current.
        const rows = await Assignment.find({
          rollno: student.rollno,
          collegeId: collegeQuery(req),
          completionStatus: 'Incomplete',
          $or: [
            { semesterId: student.semesterId },
            { semesterId: { $in: [null, ''] }, subjectId: { $in: subjectIds } }
          ]
        })
          .select('assignmentName subjectId dueDate').sort({ dueDate: 1 }).lean();
        return {
          pending: rows.length,
          items: rows.slice(0, 4).map((a) => ({
            _id: a._id,
            title: a.assignmentName,
            subjectName: names[a.subjectId] || a.subjectId,
            dueDate: a.dueDate,
            overdue: a.dueDate ? endOfAcademicDay(a.dueDate) < now.getTime() : false
          }))
        };
      }),

      widget('exams', async () => {
        const { filter } = await studentExamVisibility(student);
        const rows = await Exam.find({ subjectId: { $in: subjectIds }, date: { $gte: today }, ...filter })
          .sort({ date: 1, time: 1 }).limit(3).lean();
        return { items: rows.map((e) => ({ ...e, subjectName: names[e.subjectId] || e.subjectName || e.subjectId })) };
      }),

      widget('fees', async () => {
        const fee = (await feeStatusFor([student]))[student.rollno];
        return { ...fee, semesterId: student.semesterId, semesterName: student.semesterName };
      }),

      widget('admit', async () => {
        const session = await ExamSession.findOne({ semesterId: student.semesterId, active: true, status: 'Published' })
          .sort({ createdAt: -1 }).lean();
        const registration = session
          ? await ExamRegistration.findOne({ rollno: student.rollno, sessionId: session.sessionId }).lean()
          : null;
        const state = await admitStateFor(student, session, registration, settings);
        const { filter: visiblePapers } = await studentExamVisibility(student);
        const papers = session
          // Only the student's own papers, as on the Exams page (C9).
          ? (session.schedulePublished
            ? await Exam.countDocuments({
              sessionId: session.sessionId,
              subjectId: { $in: (await eligiblePapers(session, student)).map((p) => p.subjectId) }
            })
            : 0)
          : await Exam.countDocuments({ subjectId: { $in: subjectIds }, ...visiblePapers });
        const releaseDate = session?.admitReleaseDate || settings.admitReleaseDate || null;
        return {
          status: state.status,
          sessionId: session?.sessionId || '',
          sessionName: session?.name || '',
          released: state.status === 'Available' || state.status === 'Reissued',
          releaseDate,
          eligible: state.status !== 'On hold',
          reasons: state.reasons,
          examTitle: session?.name || settings.examTitle || 'Examination',
          papers
        };
      }),

      widget('result', async () => {
        // Built from the Results page payload (MA8): only published results,
        // withheld/pending subjects without marks, and the same percentage
        // and pass rule, so the card never disagrees with the Results page.
        const payload = await resultsPayload(student.rollno, req.collegeId);
        const results = [...(payload?.results || [])]
          .sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0));
        const latest = results[0];
        if (!latest) return { latest: null };
        return {
          latest: {
            semesterId: latest.semesterId,
            semesterName: latest.semesterName,
            publishedAt: latest.publishedAt,
            scope: latest.scope,
            subjects: latest.subjects.length,
            percentage: latest.overallPercentage,
            status: latest.resultStatus,
            withheld: latest.withheld,
            pending: latest.pending,
            passed: latest.passed
          }
        };
      }),

      widget('requests', async () => {
        const rows = await collectRequests(req.user);
        // Every request still awaiting a decision (pending, open, in review,
        // under review...), as on the My Requests page (C1), plus those
        // returned to the student for correction.
        const open = rows.filter((r) => r.state === 'open');
        const returned = rows.filter((r) => r.state === 'returned');
        return { pending: open.length, returned: returned.length, items: [...returned, ...open].slice(0, 3) };
      }),

      widget('announcements', async () => ({
        items: await Announcement.find(await audienceFilter(req.user)).sort({ date: -1, createdAt: -1 }).limit(4).lean()
      })),

      widget('events', async () => ({
        items: await Event.find({ ...eventAudienceQuery(req), date: { $gte: today } })
          .sort({ date: 1 }).limit(4).lean()
      }))
    ]);

    res.json({
      student: {
        name: student.name,
        rollno: student.rollno,
        enroll: student.enroll,
        photo: student.photo,
        courseName: student.courseName,
        semesterId: student.semesterId,
        semesterName: student.semesterName,
        section: student.section || '',
        labGroup: student.labGroup || '',
        enrolmentStatus: student.enrolmentStatus || 'Active'
      },
      today: DAY_KEYS[now.getDay()],
      todayDate: ymd(now),
      schedule,
      attendance,
      assignments,
      exams,
      fees,
      admit,
      result,
      requests,
      announcements,
      events
    });
  } catch (error) {
    sendError(res, error, 'Could not load dashboard');
  }
}
