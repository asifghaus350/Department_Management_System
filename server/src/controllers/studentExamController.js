import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import ExamSession from '../models/ExamSession.js';
import Exam from '../models/Exam.js';
import ExamRegistration from '../models/ExamRegistration.js';
import AdmitCard from '../models/AdmitCard.js';
import AdmitCardCorrection from '../models/AdmitCardCorrection.js';
import Notification from '../models/Notification.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { getSettings } from '../utils/settings.js';
import { endOfAcademicDay, academicTimezone } from '../utils/academicTime.js';
import { sendError } from '../utils/crud.js';
import { loadStudent, studentSemesters, BLOCKED_STATUSES } from './studentPortalController.js';
import { eligibilityFor } from './admitController.js';

const CORRECTION_FIELDS = ['Name', 'Photo', 'Roll number', 'Enrolment number', 'Programme', 'Semester', 'Papers', 'Centre'];

function dateValue(value) {
  return value ? new Date(value) : null;
}

// End of the deadline day in the college time zone (B18).
function endOfDay(value, settings) {
  return new Date(endOfAcademicDay(value, settings?.academicTimezone ?? academicTimezone()));
}

function readable(value) {
  const d = dateValue(value);
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    : '';
}

// Registration window combines the college-wide switch with the session dates.
export function registrationWindow(session, settings) {
  const enabled = Boolean(settings?.examRegistrationEnabled);
  const openAt = dateValue(session?.registrationOpen);
  const deadline = dateValue(session?.registrationDeadline);
  const now = new Date();
  let status = 'Open';
  if (!enabled) status = 'Disabled';
  else if (openAt && now < openAt) status = 'Upcoming';
  else if (deadline && now > endOfDay(deadline, settings)) status = 'Closed';
  return {
    enabled,
    open: status === 'Open',
    status,
    openAt,
    deadline,
    message: status === 'Disabled'
      ? 'Exam registration is not enabled for this academic session.'
      : status === 'Upcoming'
        ? `Registration opens on ${readable(openAt)}.`
        : status === 'Closed'
          ? `The form deadline was ${readable(deadline)}.`
          : `Submit your exam form by ${readable(deadline) || 'the published deadline'}.`
  };
}

// Sessions the student is allowed to see: current semester plus record history.
export async function accessibleSessions(student) {
  const placements = await studentSemesters(student);
  const ids = placements.map((p) => p.semesterId);
   return ExamSession.find({ active: true, status: 'Published', semesterId: { $in: ids } })
    .sort({ academicYear: -1, createdAt: -1 })
    .lean();
}

// Exam papers a student may see. Papers in a session appear only once that
// session is Published, belongs to the student's own semesters and its date
// sheet is published. Papers outside any session are the admin's plain date
// sheet and stay visible.
export async function studentExamVisibility(student) {
  const sessions = (await accessibleSessions(student)).filter((s) => s.schedulePublished);
  const sessionIds = sessions.map((s) => s.sessionId);
  return {
    sessionIds,
    filter: { $or: [{ sessionId: { $in: ['', null] } }, { sessionId: { $exists: false } }, { sessionId: { $in: sessionIds } }] }
  };
}

export async function eligiblePapers(session, student) {
  if (!session) return [];
  const [regular, subjects] = await Promise.all([
    Subject.find({ semesterId: session.semesterId }).select('subjectId name credits type -_id').lean(),
    Subject.find({ subjectId: { $in: (session.backlogSubjects || []).map((b) => b.subjectId) } })
      .select('subjectId name credits -_id').lean()
  ]);
  const names = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
  const approved = student ? await ElectiveRegistration.distinct('subjectId', { rollno: student.rollno, status: 'Approved' }) : [];
  const rows = regular.filter((s) => s.type !== 'Elective' || approved.includes(s.subjectId)).map((s) => ({
    subjectId: s.subjectId,
    subjectName: s.name,
    paperCode: s.subjectId,
    type: 'Regular',
    credits: s.credits || 0
  }));
  (session.backlogSubjects || []).forEach((b) => {
    if (!b.subjectId) return;
    rows.push({
      subjectId: b.subjectId,
      subjectName: names[b.subjectId]?.name || b.name || b.subjectId,
      paperCode: b.paperCode || b.subjectId,
      type: 'Backlog',
      credits: names[b.subjectId]?.credits || 0
    });
  });
  const seen = new Set();
  return rows.filter((p) => (seen.has(p.subjectId) ? false : (seen.add(p.subjectId), true)));
}

function emptyAdmit(reasons = []) {
  return {
    status: 'Not issued yet',
    reasons,
    nextActions: [],
    card: null,
    version: 0,
    issuedBy: '',
    issuedAt: null,
    snapshot: null,
    papers: [],
    overridden: false
  };
}

// The single source of truth for what the student sees on the admit-card tab.
export async function admitStateFor(student, session, registration, settings) {
  if (!session) return emptyAdmit(['No exam session has been selected.']);
  if (!session.schedulePublished) return emptyAdmit(['Date sheet is not published for this session yet.']);

  const release = dateValue(session.admitReleaseDate) || dateValue(settings?.admitReleaseDate);
  if (release && release > new Date()) {
    return emptyAdmit([`Admit cards will be released on ${readable(release)}.`]);
  }

  const latest = await AdmitCard.findOne({ rollno: student.rollno, sessionId: session.sessionId })
    .sort({ version: -1 }).lean();
  const [status] = await eligibilityFor([student], settings);
  const actionsFor = (reasons) => {
    const nextActions = [];
    if (reasons.some((r) => /fee/i.test(r))) nextActions.push({ label: 'Pay fees', to: '/student/fees' });
    if (reasons.some((r) => /attendance/i.test(r))) nextActions.push({ label: 'View attendance', to: '/student/attendance' });
    return nextActions;
  };

  if (latest?.status === 'On hold') {
    // Show the live reason when the hold comes from eligibility; the recorded
    // reason explains a hold placed directly by the Exam Cell.
    const reasons = status.reasons.length && (!status.override || status.blocked)
      ? status.reasons
      : [latest.holdReason || 'Held by the Exam Cell.'];
    return {
      ...emptyAdmit(reasons),
      status: 'On hold',
      card: latest,
      version: latest.version,
      issuedBy: latest.issuedBy,
      issuedAt: latest.issuedAt,
      snapshot: latest.snapshot,
      papers: latest.papers,
      nextActions: actionsFor(reasons).length ? actionsFor(reasons) : [{ label: 'View details', to: 'admit' }]
    };
  }

  if (!registration || registration.status !== 'Approved') {
    return emptyAdmit([
      registration?.status === 'Rejected'
        ? `Exam form was not approved: ${registration.remark || 'contact the Exam Cell'}`
        : registration?.status === 'Submitted'
          ? 'Exam form submitted. Waiting for Exam Cell approval.'
          : 'Submit the exam form and get it approved before the admit card can be issued.'
    ]);
  }

  if (status.reasons.length && (!status.override || status.blocked)) {
    return { ...emptyAdmit(status.reasons), status: 'On hold', nextActions: actionsFor(status.reasons) };
  }

  if (!latest || ['Superseded', 'Not issued yet'].includes(latest.status)) {
    return emptyAdmit(['Eligibility is complete. The admit card is awaiting issue by the Exam Cell.']);
  }

  return {
    status: latest.status,
    reasons: [],
    nextActions: [],
    card: latest,
    version: latest.version,
    issuedBy: latest.issuedBy,
    issuedAt: latest.issuedAt,
    snapshot: latest.snapshot,
    papers: latest.papers,
    overridden: Boolean(status.override)
  };
}

async function notifyStudent(rollno, title, message, link, collegeId = 'MAIN') {
  await Notification.create({
    title,
    message,
    audience: 'student',
    recipient: rollno,
    link: link || '',
    collegeId: collegeId || 'MAIN',
    createdBy: 'exam-cell'
  });
}

// GET /api/student/exam-options
export async function examOptions(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const settings = await getSettings();
    const sessions = await accessibleSessions(student);
    const semesters = await studentSemesters(student);
    const academicYears = [...new Set(sessions.map((s) => s.academicYear).filter(Boolean))]
      .sort((a, b) => b.localeCompare(a));
    res.json({
      student: {
        rollno: student.rollno,
        name: student.name,
        courseId: student.courseId,
        courseName: student.courseName,
        semesterId: student.semesterId,
        semesterName: student.semesterName
      },
      academicYears,
      semesters,
      sessions: sessions.map((s) => ({ ...s, window: registrationWindow(s, settings) })),
      settings: {
        examRegistrationEnabled: settings.examRegistrationEnabled,
        institutionName: settings.institutionName,
        examTitle: settings.examTitle,
        admitRequireFees: settings.admitRequireFees,
        admitRequireAttendance: settings.admitRequireAttendance
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load exam options');
  }
}

// GET /api/student/exams?sessionId=... — everything the page needs, one call.
export async function examOverview(req, res) {
  try {
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const settings = await getSettings();
    const sessions = await accessibleSessions(student);
    const sessionId = req.query.sessionId || sessions[0]?.sessionId || '';
    const session = sessions.find((s) => s.sessionId === sessionId) || null;

    const [registration, schedule, corrections] = await Promise.all([
      session ? ExamRegistration.findOne({ rollno: student.rollno, sessionId }).lean() : Promise.resolve(null),
      session ? Exam.find({ sessionId }).sort({ date: 1, time: 1 }).lean() : Promise.resolve([]),
      session ? AdmitCardCorrection.find({ rollno: student.rollno, sessionId }).sort({ createdAt: -1 }).lean() : Promise.resolve([])
    ]);
    const papers = session ? await eligiblePapers(session, student) : [];
    const selectedIds = new Set((registration?.papers || []).map((p) => p.subjectId));
    const admit = await admitStateFor(student, session, registration, settings);

    res.json({
      student: {
        rollno: student.rollno,
        name: student.name,
        enroll: student.enroll,
        photo: student.photo,
        dob: student.dob,
        courseId: student.courseId,
        courseName: student.courseName,
        semesterId: student.semesterId,
        semesterName: student.semesterName,
        section: student.section || '',
        labGroup: student.labGroup || ''
      },
      sessions: sessions.map((s) => ({ ...s, window: registrationWindow(s, settings) })),
      session,
      window: registrationWindow(session, settings),
      papers: papers.map((p) => ({ ...p, selected: selectedIds.has(p.subjectId) })),
      registration,
      schedule: session?.schedulePublished
        ? schedule.filter((s) => papers.some((p) => p.subjectId === s.subjectId)) : [],
      admit,
      corrections,
      settings: {
        examRegistrationEnabled: settings.examRegistrationEnabled,
        institutionName: settings.institutionName,
        examTitle: settings.examTitle,
        admitRequireFees: settings.admitRequireFees,
        admitRequireAttendance: settings.admitRequireAttendance
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load exam details');
  }
}

// POST /api/student/exams/register
export async function submitRegistration(req, res) {
  try {
    const { sessionId, subjectIds } = req.body;
    if (!sessionId || !Array.isArray(subjectIds) || !subjectIds.length) {
      return res.status(400).json({ message: 'Select at least one paper' });
    }
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    // A suspended, detained, withdrawn or graduated student cannot register
    // for an examination (MA3), the same rule the elective selection uses.
    if (BLOCKED_STATUSES.includes(student.enrolmentStatus)) {
      return res.status(403).json({ message: `Exam registration is not open to a ${student.enrolmentStatus.toLowerCase()} student`, code: 'ENROLMENT_BLOCKED' });
    }
    const settings = await getSettings();
    const session = await ExamSession.findOne({ sessionId, active: true }).lean();
    if (!session) return res.status(404).json({ message: 'Exam session not found' });

    const allowed = await accessibleSessions(student);
    if (!allowed.some((s) => s.sessionId === sessionId)) {
      return res.status(403).json({ message: 'This exam session is not available to you' });
    }
    const win = registrationWindow(session, settings);
    if (!win.open) return res.status(400).json({ message: win.message });

    const papers = await eligiblePapers(session, student);
    const selected = papers.filter((p) => subjectIds.includes(p.subjectId));
    if (new Set(subjectIds).size !== subjectIds.length || selected.length !== subjectIds.length) {
      return res.status(400).json({ message: 'Every selected paper must be eligible and listed only once' });
    }
    if (!selected.length) return res.status(400).json({ message: 'None of the selected papers is eligible' });

    const existing = await ExamRegistration.findOne({ rollno: student.rollno, sessionId });
    if (existing && existing.status !== 'Rejected') {
      return res.status(409).json({ message: 'Your exam form has already been submitted' });
    }

    const acknowledgementNo = existing?.acknowledgementNo
      || `EXR-${sessionId}-${student.rollno}-${Date.now().toString().slice(-6)}`;
    const payload = {
      rollno: student.rollno,
      name: student.name,
      courseId: student.courseId,
      semesterId: session.semesterId,
      academicYear: session.academicYear,
      sessionId,
      papers: selected.map((p) => ({
        subjectId: p.subjectId,
        subjectName: p.subjectName,
        paperCode: p.paperCode,
        type: p.type,
        credits: p.credits
      })),
      examFee: session.examFee || 0,
      status: 'Submitted',
      acknowledgementNo,
      submittedAt: new Date(),
      reviewedBy: '',
      reviewedAt: null,
      remark: ''
    };
    const doc = await ExamRegistration.findOneAndUpdate(
      { rollno: student.rollno, sessionId },
      { $set: payload },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    await notifyStudent(
      student.rollno,
      'Exam form submitted',
      `Your exam form for ${session.name} was submitted (${acknowledgementNo}).`,
      `/student/exams?sessionId=${encodeURIComponent(sessionId)}&tab=registration`,
      req.collegeId || req.user?.collegeId || 'MAIN'
    );
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit exam form');
  }
}

// POST /api/student/exams/admit-correction (multipart: optional document)
export async function raiseAdmitCorrection(req, res) {
  try {
    const { sessionId, field, currentValue, requestedValue, reason } = req.body;
    if (!sessionId || !CORRECTION_FIELDS.includes(field)) {
      return res.status(400).json({ message: 'Select a valid field to correct' });
    }
    if (!String(reason || '').trim() || String(reason).trim().length < 5) {
      return res.status(400).json({ message: 'Give a reason (at least 5 characters)' });
    }
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    // Only a session the student can see: Published, active, in their own semesters.
    const session = (await accessibleSessions(student)).find((s) => s.sessionId === String(sessionId));
    if (!session) return res.status(404).json({ message: 'Exam session not found' });
    // One open request per field and session: a second identical request
    // would only queue duplicate work for the Exam Cell.
    const pending = await AdmitCardCorrection.findOne({ rollno: student.rollno, sessionId: String(sessionId), field, status: 'Pending' })
      .select('reference -_id').lean();
    if (pending) {
      return res.status(409).json({ message: `Your ${field.toLowerCase()} correction ${pending.reference} is already with the Exam Cell`, code: 'DUPLICATE_CORRECTION' });
    }
    // A new photo is sent as the uploaded image, not typed (MA10).
    if (field === 'Photo' && !(req.file && /^image\/(jpeg|png)$/.test(req.file.mimetype))) {
      return res.status(400).json({ message: 'Upload the new photo as a JPG or PNG file', code: 'PHOTO_REQUIRED' });
    }
    if (field !== 'Photo' && !String(requestedValue || '').trim()) {
      return res.status(400).json({ message: 'Enter the correct value' });
    }
    if (String(requestedValue || '').length > 300 || String(currentValue || '').length > 300 || String(reason).trim().length > 1000) {
      return res.status(400).json({ message: 'Keep the values under 300 and the reason under 1000 characters' });
    }
    const card = await AdmitCard.findOne({ rollno: student.rollno, sessionId }).sort({ version: -1 }).lean();

    const doc = await AdmitCardCorrection.create({
      rollno: student.rollno,
      name: student.name,
      sessionId,
      cardId: card?._id || null,
      reference: `ADC-${Date.now().toString().slice(-8)}-${Math.floor(Math.random() * 90 + 10)}`,
      field,
      currentValue: String(currentValue || ''),
      requestedValue: field === 'Photo' ? 'New photo (uploaded)' : String(requestedValue || ''),
      reason: String(reason).trim(),
      document: req.file ? `/uploads/${req.file.filename}` : '',
      status: 'Pending'
    });
    await notifyStudent(
      student.rollno,
      'Admit card correction received',
      `Your ${field.toLowerCase()} correction request ${doc.reference} is with the Exam Cell.`,
      `/student/exams?sessionId=${encodeURIComponent(sessionId)}&tab=requests`,
      req.collegeId || req.user?.collegeId || 'MAIN'
    );
    res.status(201).json(doc);
  } catch (error) {
    if (error?.code === 11000 && String(error.message).includes('one_pending_admit_correction_per_field')) {
      return res.status(409).json({ message: 'This correction is already with the Exam Cell', code: 'DUPLICATE_CORRECTION' });
    }

    sendError(res, error, 'Could not submit correction request');
  }
}

// GET /api/student/exams/corrections?sessionId=
export async function listAdmitCorrections(req, res) {
  try {
    const query = { rollno: req.user.identifier };
    if (req.query.sessionId) query.sessionId = req.query.sessionId;
    const rows = await AdmitCardCorrection.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows.map((r) => ({
      ...r,
      currentRole: 'Exam Cell',
      nextRole: r.status === 'Pending' ? 'Exam Cell' : ''
    })));
  } catch (error) {
    sendError(res, error, 'Could not load correction requests');
  }
}
