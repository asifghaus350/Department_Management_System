import mongoose from 'mongoose';
import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Marks from '../models/Marks.js';
import ResultPublication from '../models/ResultPublication.js';
import RevaluationRequest from '../models/RevaluationRequest.js';
import ExamSession from '../models/ExamSession.js';
import Exam from '../models/Exam.js';
import ExamRegistration from '../models/ExamRegistration.js';
import AdmitCard from '../models/AdmitCard.js';
import AdmitCardCorrection from '../models/AdmitCardCorrection.js';
import Notification from '../models/Notification.js';
import { loadStudent } from './studentPortalController.js';
import { notifyStudents } from '../utils/notify.js';
import { eligibilityFor } from './admitController.js';
import { admitStateFor } from './studentExamController.js';
import { getSettings } from '../utils/settings.js';
import { sendError } from '../utils/crud.js';
import { buildPdf, pdfFilename } from '../utils/pdf.js';
import { emitSync } from '../realtime/index.js';
import {
  academicCollegeFor, assertAcademicCollege, collegeIdQuery, collegeSemesterIds,
  resolveCollegeId, sameCollege
} from '../middleware/collegeScope.js';

function asDate(value) {
  return value === '' || value === null || value === undefined ? null : new Date(value);
}

function sessionFields(body) {
  return {
    sessionId: String(body.sessionId || '').trim(),
    name: String(body.name || '').trim(),
    academicYear: String(body.academicYear || '').trim(),
    semesterId: String(body.semesterId || '').trim(),
    courseId: String(body.courseId || '').trim(),
    registrationOpen: asDate(body.registrationOpen),
    registrationDeadline: asDate(body.registrationDeadline),
    examFee: Number(body.examFee) || 0,
    backlogSubjects: Array.isArray(body.backlogSubjects) ? body.backlogSubjects : [],
    schedulePublished: Boolean(body.schedulePublished),
    admitReleaseDate: asDate(body.admitReleaseDate),
    centre: String(body.centre || '').trim(),
    instructions: String(body.instructions || '').trim(),
    status: body.status === 'Published' ? 'Published' : 'Draft',
    active: body.active !== false
  };
}

async function notify(rollno, title, message, link, category = 'general', collegeId = 'MAIN') {
  await Notification.create({
    title,
    message,
    audience: 'student',
    recipient: rollno,
    link: link || '',
    category,
    collegeId: collegeId || 'MAIN',
    createdBy: 'exam-cell'
  });
}

async function cardContent(student, session, registration, settings) {
  const schedule = await Exam.find({ sessionId: session.sessionId }).sort({ date: 1, time: 1 }).lean();
  const selected = new Set((registration?.papers || []).map((p) => p.subjectId));
  const papers = schedule
    .filter((e) => selected.has(e.subjectId))
    .map((e) => ({
      subjectId: e.subjectId,
      subjectName: e.subjectName || e.subjectId,
      paperCode: e.paperCode || e.subjectId,
      type: registration?.papers?.find((p) => p.subjectId === e.subjectId)?.type || 'Regular',
      date: e.date,
      time: e.time || '',
      reportingTime: e.reportingTime || '',
      venue: e.venue || e.room || ''
    }));
  return {
    papers,
    snapshot: {
      name: student.name,
      photo: student.photo || '',
      enrollmentNo: student.enroll || '',
      programme: student.courseName || student.courseId,
      semester: student.semesterName || student.semesterId,
      session: session.name,
      centre: session.centre || '',
      institutionName: settings.institutionName,
      examTitle: settings.examTitle,
      instructions: session.instructions || ''
    }
  };
}

async function nextVersion(rollno, sessionId) {
  const row = await AdmitCard.findOne({ rollno, sessionId }).sort({ version: -1 }).select('version -_id').lean();
  return (row?.version || 0) + 1;
}

// ---------- Sessions ----------
export async function listSessions(req, res) {
  try {
    const semesterIds = await collegeSemesterIds(req);
    const rows = await ExamSession.find({ semesterId: { $in: semesterIds } })
      .sort({ academicYear: -1, createdAt: -1 }).lean();
    const counts = await Promise.all(rows.map(async (s) => ({
      sessionId: s.sessionId,
      registrations: await ExamRegistration.countDocuments({ sessionId: s.sessionId }),
      papers: await Exam.countDocuments({ sessionId: s.sessionId }),
      cards: await AdmitCard.countDocuments({ sessionId: s.sessionId, status: { $in: ['Available', 'Reissued'] } })
    })));
    const byId = Object.fromEntries(counts.map((c) => [c.sessionId, c]));
    res.json(rows.map((s) => ({ ...s, counts: byId[s.sessionId] || {} })));
  } catch (error) {
    sendError(res, error, 'Could not list exam sessions');
  }
}

export async function saveSession(req, res) {
  try {
    const fields = sessionFields(req.body);
    if (!fields.sessionId || !fields.name || !fields.academicYear || !fields.semesterId) {
      return res.status(400).json({ message: 'Session ID, name, academic year and semester are required' });
    }
    const id = req.params.id || req.body._id;
    for (const key of ['registrationOpen', 'registrationDeadline', 'admitReleaseDate']) {
      if (fields[key] && Number.isNaN(fields[key].getTime())) return res.status(400).json({ message: `Invalid ${key}` });
    }
    if (fields.registrationOpen && fields.registrationDeadline && fields.registrationOpen > fields.registrationDeadline) {
      return res.status(400).json({ message: 'Registration deadline must be on or after the opening date' });
    }
    const semesterCollege = await academicCollegeFor('semester', fields.semesterId);
    if (!semesterCollege) return res.status(400).json({ message: 'Unknown semester' });
    if (!sameCollege(req, semesterCollege)) return res.status(404).json({ message: 'Semester not found' });
    const semester = await Semester.findOne({ semesterId: fields.semesterId }).lean();
    if (!semester) return res.status(400).json({ message: 'Unknown semester' });
    if (fields.courseId && semester.courseId && fields.courseId !== semester.courseId) {
      return res.status(400).json({ message: 'Semester belongs to a different programme' });
    }
    if (id) {
      const existing = await ExamSession.findById(id).lean();
      if (!existing) return res.status(404).json({ message: 'Exam session not found' });
      if (existing.sessionId !== fields.sessionId || existing.semesterId !== fields.semesterId) {
        return res.status(409).json({ message: 'Session and semester identity cannot be changed. Create a separate examination session.' });
      }
    } else if (await ExamSession.exists({ sessionId: fields.sessionId })) {
      return res.status(409).json({ message: 'Session ID already exists. Edit the existing session.' });
    }
    const query = id ? { _id: id } : { sessionId: fields.sessionId };
    const wasPublished = Boolean((await ExamSession.findOne(query).select('schedulePublished -_id').lean())?.schedulePublished);
    const doc = await ExamSession.findOneAndUpdate(query, { $set: fields }, {
      new: true, upsert: !id, runValidators: true, setDefaultsOnInsert: true
    }).lean();
    if (doc.schedulePublished && !wasPublished) {
      // X12: the semester's students are told the date sheet is out.
      const students = await Student.find({ semesterId: doc.semesterId, collegeId: collegeIdQuery(semesterCollege) })
        .select('rollno -_id').lean();
      await notifyStudents(students.map((s) => s.rollno), {
        title: `Date sheet published: ${doc.name}`,
        message: `The date sheet for ${doc.name} is published. Check your papers and the exam form.`,
        link: `/student/exams?sessionId=${encodeURIComponent(doc.sessionId)}`, recordId: doc.sessionId,
        createdBy: req.user.identifier, collegeId: resolveCollegeId(semesterCollege)
      });
    }
    res.status(id ? 200 : 201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save exam session');
  }
}

export async function removeSession(req, res) {
  try {
    const session = await ExamSession.findById(req.params.id).lean();
    if (!session) return res.status(404).json({ message: 'Exam session not found' });
    await assertAcademicCollege(req, 'semester', session.semesterId, 'Exam session');
    const used = await Promise.all([
      Exam.exists({ sessionId: session.sessionId }),
      ExamRegistration.exists({ sessionId: session.sessionId }),
      AdmitCard.exists({ sessionId: session.sessionId }),
      AdmitCardCorrection.exists({ sessionId: session.sessionId }),
      Marks.exists({ session: session.sessionId }),
      ResultPublication.exists({ sessionId: session.sessionId }),
      RevaluationRequest.exists({ sessionId: session.sessionId })
    ]);
    if (used.some(Boolean)) return res.status(409).json({ message: 'This session has examination records. Deactivate it instead of deleting history.' });
    await ExamSession.deleteOne({ _id: req.params.id });
    res.json({ message: 'Exam session removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove exam session');
  }
}

// ---------- Published schedule ----------
export async function listSchedule(req, res) {
  try {
    const sessionId = req.query.sessionId || '';
    const session = sessionId ? await ExamSession.findOne({ sessionId }).lean() : null;
    if (sessionId && !session) return res.status(404).json({ message: 'Exam session not found' });
    if (session) await assertAcademicCollege(req, 'semester', session.semesterId, 'Exam session');
    const sessions = session ? [session] : await ExamSession.find({
      semesterId: { $in: await collegeSemesterIds(req) }
    }).select('sessionId -_id').lean();
    const allowed = sessions.map((s) => s.sessionId);
    const query = { sessionId: session ? session.sessionId : { $in: allowed } };
    const rows = await Exam.find(query).sort({ date: 1, time: 1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load date sheet');
  }
}

export async function savePaper(req, res) {
  try {
    const { sessionId, subjectId } = req.body;
    if (!sessionId || !subjectId) return res.status(400).json({ message: 'Session and subject are required' });
    const [session, subject] = await Promise.all([
      ExamSession.findOne({ sessionId }).lean(),
      Subject.findOne({ subjectId: String(subjectId).trim() }).lean()
    ]);
    if (!session || !subject) return res.status(400).json({ message: 'Valid examination session and subject are required' });
    const [sessionCollege, subjectCollege] = await Promise.all([
      academicCollegeFor('semester', session.semesterId),
      academicCollegeFor('subject', subject.subjectId)
    ]);
    if (!sameCollege(req, sessionCollege) || !sameCollege(req, subjectCollege)) {
      return res.status(404).json({ message: 'Examination session or subject not found' });
    }
    if (subject.semesterId !== session.semesterId
        && !session.backlogSubjects?.some((paper) => paper.subjectId === subject.subjectId)) {
      return res.status(400).json({ message: 'Subject is not mapped to this examination session' });
    }
    const fields = {
      sessionId,
      subjectId: String(subjectId).trim(),
      subjectName: String(req.body.subjectName || '').trim(),
      date: asDate(req.body.date),
      time: String(req.body.time || '').trim(),
      room: String(req.body.room || '').trim(),
      paperCode: String(req.body.paperCode || subjectId).trim(),
      reportingTime: String(req.body.reportingTime || '').trim(),
      venue: String(req.body.venue || req.body.room || '').trim(),
      examType: req.body.examType === 'Backlog' ? 'Backlog' : 'Regular'
    };
    if (!fields.date || Number.isNaN(fields.date.getTime())) return res.status(400).json({ message: 'A valid exam date is required' });
    const id = req.params.id || req.body._id;
    if (id && !await Exam.exists({ _id: id, sessionId, subjectId: fields.subjectId })) {
      return res.status(409).json({ message: 'Paper identity cannot be changed. Select the original session and subject.' });
    }
    const query = id ? { _id: id } : { sessionId, subjectId, examType: fields.examType };
    const doc = await Exam.findOneAndUpdate(query, { $set: fields }, {
      new: true, upsert: !id, runValidators: true, setDefaultsOnInsert: true
    }).lean();
    const cardsReissued = await refreshIssuedCards(sessionId, fields.subjectId, req.user.identifier, sessionCollege);
    res.status(id ? 200 : 201).json({ ...doc, cardsReissued });
  } catch (error) {
    sendError(res, error, 'Could not save paper');
  }
}

// X3: an issued card carries a copy of its papers. When the date sheet
// changes, every live card of the session whose papers now differ is reissued
// as the next version (the student is notified). The card stays on hold if the
// student no longer qualifies, and reviewed corrections are kept. A failure
// for one card never undoes the date sheet change.
const paperKey = (papers) => JSON.stringify((papers || []).map((p) => [
  p.subjectId, p.subjectName || '', p.paperCode || '', p.type || '',
  p.date ? new Date(p.date).toISOString() : '', p.time || '', p.reportingTime || '', p.venue || ''
]).sort());

async function refreshIssuedCards(sessionId, subjectId, actor, college) {
  const session = await ExamSession.findOne({ sessionId }).lean();
  if (!session?.schedulePublished) return 0;
  const cards = await AdmitCard.find({ sessionId, status: { $in: ['Available', 'Reissued'] } }).lean();
  if (!cards.length) return 0;
  const [registrations, settings] = await Promise.all([
    ExamRegistration.find({ sessionId, rollno: { $in: cards.map((c) => c.rollno) } }).lean(),
    getSettings()
  ]);
  const regOf = Object.fromEntries(registrations.map((r) => [r.rollno, r]));
  let reissued = 0;
  for (const card of cards) {
    try {
      const registration = regOf[card.rollno];
      const affected = card.papers?.some((p) => p.subjectId === subjectId)
        || registration?.papers?.some((p) => p.subjectId === subjectId);
      if (!affected) continue;
      const student = await loadStudent(card.rollno);
      if (!student) continue;
      const { papers } = await cardContent(student, session, registration, settings);
      if (paperKey(papers) === paperKey(card.papers)) continue;
      const blockers = await eligibilityBlockers(student, settings, college);
      if (await reissueCard(card, actor, { blockers, preserveSnapshot: true })) reissued += 1;
    } catch (error) {
      console.error(`Admit card ${card.rollno}/${sessionId} was not refreshed after a date sheet change:`, error.message);
    }
  }
  return reissued;
}

export async function removePaper(req, res) {
  try {
    const paper = await Exam.findById(req.params.id).lean();
    if (!paper) return res.status(404).json({ message: 'Paper not found' });
    const session = await ExamSession.findOne({ sessionId: paper.sessionId }).lean();
    const college = await assertAcademicCollege(req, 'semester', session?.semesterId || '', 'Exam session');
    await Exam.deleteOne({ _id: req.params.id });
    const cardsReissued = await refreshIssuedCards(paper.sessionId, paper.subjectId, req.user.identifier, college);
    res.json({ message: 'Paper removed from the date sheet', cardsReissued });
  } catch (error) {
    sendError(res, error, 'Could not remove paper');
  }
}

// ---------- Registrations ----------
export async function registrationList(req, res) {
  try {
    const sessionId = req.query.sessionId || '';
    const session = sessionId ? await ExamSession.findOne({ sessionId }).lean() : null;
    if (sessionId && !session) return res.status(404).json({ message: 'Exam session not found' });
    if (session) await assertAcademicCollege(req, 'semester', session.semesterId, 'Exam session');
    const sessions = session ? [session] : await ExamSession.find({
      semesterId: { $in: await collegeSemesterIds(req) }
    }).select('sessionId -_id').lean();
    const query = { sessionId: session ? session.sessionId : { $in: sessions.map((s) => s.sessionId) } };
    const rows = await ExamRegistration.find(query).sort({ submittedAt: -1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load registrations');
  }
}

export async function reviewRegistration(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Decision must be Approved or Rejected' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Registration not found' });
    const existing = await ExamRegistration.findById(req.params.id).lean();
    if (!existing) return res.status(404).json({ message: 'Registration not found' });
    const session = await ExamSession.findOne({ sessionId: existing.sessionId }).lean();
    await assertAcademicCollege(req, 'semester', session?.semesterId || '', 'Exam session');
    await assertAcademicCollege(req, 'student', existing.rollno, 'Student');
    // A decision is final (MA12): only a submitted form is decided, once. A
    // rejected student submits a fresh form, which comes back as Submitted.
    if (existing.status !== 'Submitted') {
      return res.status(409).json({ message: `This exam form is already ${existing.status.toLowerCase()}`, code: 'ALREADY_DECIDED' });
    }
    const doc = await ExamRegistration.findOneAndUpdate({ _id: req.params.id, status: 'Submitted' }, {
      $set: {
        status,
        remark: String(remark || '').trim(),
        reviewedBy: req.user.identifier,
        reviewedAt: new Date()
      }
    }, { new: true, runValidators: true }).lean();
    if (!doc) return res.status(409).json({ message: 'This exam form was decided meanwhile', code: 'ALREADY_DECIDED' });
    await notify(
      doc.rollno,
      `Exam form ${status.toLowerCase()}`,
      `Your exam form ${doc.acknowledgementNo} was ${status.toLowerCase()}${doc.remark ? `: ${doc.remark}` : '.'}`,
      `/student/exams?sessionId=${encodeURIComponent(doc.sessionId)}&tab=registration`,
      'general',
      req.collegeId || req.user?.collegeId || 'MAIN'
    );
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review registration');
  }
}

// ---------- Admit cards ----------
export async function admitQueue(req, res) {
  try {
    const session = await ExamSession.findOne({ sessionId: req.query.sessionId || '' }).lean();
    if (!session) return res.status(404).json({ message: 'Exam session not found' });
    const college = await assertAcademicCollege(req, 'semester', session.semesterId, 'Exam session');
    const students = await Student.find({ semesterId: session.semesterId, collegeId: collegeIdQuery(college) })
      .select('rollno name courseId semesterId -_id').sort({ rollno: 1 }).lean();
    const settings = await getSettings();
    const [eligibility, registrations, cards] = await Promise.all([
      eligibilityFor(students, settings, college),
      ExamRegistration.find({ sessionId: session.sessionId }).lean(),
      AdmitCard.find({ sessionId: session.sessionId }).sort({ version: -1 }).lean()
    ]);
    const regMap = Object.fromEntries(registrations.map((r) => [r.rollno, r]));
    const latestCard = {};
    cards.forEach((c) => { if (!latestCard[c.rollno]) latestCard[c.rollno] = c; });
    res.json({
      session,
      rows: eligibility.map((e) => ({
        ...e,
        registration: regMap[e.rollno] || null,
        card: latestCard[e.rollno] || null
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load admit card queue');
  }
}

export async function issueAdmit(req, res) {
  try {
    const { sessionId, rollno } = req.body;
    const holdReason = String(req.body.holdReason || '').trim();
    if (!sessionId || !rollno) return res.status(400).json({ message: 'Session and roll number are required' });
    const [session, student, settings] = await Promise.all([
      ExamSession.findOne({ sessionId }).lean(),
      Student.findOne({ rollno }).select('-password').lean(),
      getSettings()
    ]);
    if (!session || !student) return res.status(404).json({ message: 'Session or student not found' });
    const college = await assertAcademicCollege(req, 'semester', session.semesterId, 'Exam session');
    await assertAcademicCollege(req, 'student', rollno, 'Student');
    const full = await loadStudent(rollno, college);
    const registration = await ExamRegistration.findOne({ rollno, sessionId }).lean();
    if (!session.schedulePublished) return res.status(400).json({ message: 'Publish the date sheet before issuing cards' });
    if (!registration || registration.status !== 'Approved') {
      return res.status(400).json({ message: 'The exam form is not approved yet' });
    }

    const [eligibility] = await eligibilityFor([full], settings, college);
    const blockers = holdReason ? [holdReason] : eligibility.reasons;
    const version = await nextVersion(rollno, sessionId);
    // An override never lifts an enrolment block (X4).
    const blockersExist = blockers.length > 0 && !(eligibility.override && !eligibility.blocked && !holdReason);

    const { papers, snapshot } = await cardContent(full, session, registration, settings);
    // A newer version always replaces the old one: an older available card must
    // never stay printable after the student has been placed on hold.
    await AdmitCard.updateMany(
      { rollno, sessionId, version: { $lt: version } }, { $set: { status: 'Superseded' } }
    );
    const doc = await AdmitCard.create({
      rollno,
      name: full.name,
      courseId: full.courseId,
      semesterId: session.semesterId,
      sessionId,
      version,
      status: blockersExist ? 'On hold' : 'Available',
      holdReason: blockersExist ? blockers.join('; ') : '',
      papers: blockersExist ? [] : papers,
      snapshot: blockersExist ? {} : snapshot,
      issuedBy: req.user.identifier,
      issuedAt: new Date(),
      registrationId: registration._id
    });

    await notify(
      rollno,
      blockersExist ? 'Admit card on hold' : 'Admit card issued',
      blockersExist
        ? `Your admit card for ${session.name} is on hold: ${blockers.join('; ')}`
        : `Your admit card for ${session.name} is now available (version ${version}).`,
      `/student/exams?sessionId=${encodeURIComponent(sessionId)}&tab=admit`,
      'admit-card',
      req.collegeId || req.user?.collegeId || 'MAIN'
    );
    emitSync(blockersExist ? 'admitCard.revoked' : 'admitCard.published', {
      users: [rollno], roles: ['examCell', 'admin']
    }, { resourceId: doc._id, version: doc.version });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not issue admit card');
  }
}

// A card may only be released when the student currently qualifies. An
// approved override is the only exception.
async function eligibilityBlockers(student, settings, college) {
  const [row] = await eligibilityFor([student], settings, college);
  return row.override && !row.blocked ? [] : row.reasons;
}

// Creates the next version of a card. When the student is no longer eligible,
// the new version is stored on hold instead of silently reviving access.
export async function reissueCard(card, actor, { blockers = [], preserveSnapshot = false } = {}) {
  const [session, student, settings] = await Promise.all([
    ExamSession.findOne({ sessionId: card.sessionId }).lean(),
    loadStudent(card.rollno),
    getSettings()
  ]);
  if (!session || !student) return null;
  const registration = await ExamRegistration.findOne({ rollno: card.rollno, sessionId: card.sessionId }).lean();
  const { papers, snapshot: fresh } = await cardContent(student, session, registration, settings);
  const snapshot = preserveSnapshot ? { ...fresh, ...(card.snapshot || {}) } : fresh;
  const blocked = blockers.length > 0;
  await AdmitCard.updateMany(
    { rollno: card.rollno, sessionId: card.sessionId, version: { $lte: card.version } },
    { $set: { status: 'Superseded' } }
  );
  const doc = await AdmitCard.create({
    rollno: card.rollno,
    name: student.name,
    courseId: student.courseId,
    semesterId: session.semesterId,
    sessionId: card.sessionId,
    version: card.version + 1,
    status: blocked ? 'On hold' : 'Reissued',
    holdReason: blocked ? blockers.join('; ') : '',
    papers: blocked ? [] : papers,
    // A reviewed correction is kept on the record even while the card is held.
    snapshot: blocked ? (preserveSnapshot ? snapshot : {}) : snapshot,
    issuedBy: actor,
    issuedAt: new Date(),
    registrationId: registration?._id || null
  });
  await notify(
    card.rollno,
    blocked ? 'Admit card on hold' : 'Admit card reissued',
    blocked
      ? `Your revised admit card for ${session.name} is on hold: ${blockers.join('; ')}`
      : `A revised admit card (version ${doc.version}) is available for ${session.name}.`,
    `/student/exams?sessionId=${encodeURIComponent(card.sessionId)}&tab=admit`,
    'admit-card',
    student.collegeId || 'MAIN'
  );
  emitSync(blocked ? 'admitCard.revoked' : 'admitCard.published', { users: [card.rollno], roles: ['examCell', 'admin'] },
    { resourceId: doc._id, version: doc.version });
  return doc;
}

export async function reissueAdmit(req, res) {
  try {
    const { sessionId, rollno } = req.body;
    if (!sessionId || !rollno) return res.status(400).json({ message: 'Session and roll number are required' });
    const current = await AdmitCard.findOne({ rollno, sessionId }).sort({ version: -1 }).lean();
    if (!current) return res.status(404).json({ message: 'No issued card to reissue' });
    const [session, student, settings] = await Promise.all([
      ExamSession.findOne({ sessionId }).lean(),
      loadStudent(rollno),
      getSettings()
    ]);
    if (!session || !student) return res.status(404).json({ message: 'Session or student not found' });
    const college = await assertAcademicCollege(req, 'semester', session.semesterId, 'Exam session');
    await assertAcademicCollege(req, 'student', rollno, 'Student');
    if (!session.schedulePublished) return res.status(400).json({ message: 'Publish the date sheet before issuing cards' });
    const registration = await ExamRegistration.findOne({ rollno, sessionId }).lean();
    if (!registration || registration.status !== 'Approved') {
      return res.status(400).json({ message: 'The exam form is not approved yet' });
    }
    const blockers = await eligibilityBlockers(student, settings, college);
    res.status(201).json(await reissueCard(current, req.user.identifier, { blockers }));
  } catch (error) {
    sendError(res, error, 'Could not reissue admit card');
  }
}

export async function holdAdmit(req, res) {
  try {
    const { sessionId, rollno, holdReason } = req.body;
    if (!String(holdReason || '').trim()) return res.status(400).json({ message: 'A reason is required to place a card on hold' });
    const card = await AdmitCard.findOne({ rollno, sessionId }).sort({ version: -1 });
    if (!card) return res.status(404).json({ message: 'No admit card found for this student' });
    await assertAcademicCollege(req, 'student', rollno, 'Student');
    const session = await ExamSession.findOne({ sessionId }).lean();
    await assertAcademicCollege(req, 'semester', session?.semesterId || '', 'Exam session');
    card.status = 'On hold';
    card.holdReason = String(holdReason).trim();
    card.papers = [];
    card.snapshot = {};
    await card.save();
    await notify(
      rollno,
      'Admit card on hold',
      `Your admit card for ${sessionId} is on hold: ${card.holdReason}`,
      `/student/exams?sessionId=${encodeURIComponent(sessionId)}&tab=admit`,
      'general',
      req.collegeId || req.user?.collegeId || 'MAIN'
    );
    emitSync('admitCard.revoked', { users: [rollno], roles: ['examCell', 'admin'] },
      { resourceId: card._id, version: Date.now() });
    res.json(card.toObject());
  } catch (error) {
    sendError(res, error, 'Could not place admit card on hold');
  }
}

// GET /api/admit/pdf?sessionId=&rollno= — the latest issued card as a real PDF.
// Students can only download their own card; the Exam Cell may download any.
export async function admitCardPdf(req, res) {
  try {
    const sessionId = String(req.query.sessionId || '').trim();
    if (!sessionId) return res.status(400).json({ message: 'sessionId is required' });
    const rollno = req.user.role === 'student' ? req.user.identifier : String(req.query.rollno || '').trim();
    if (!rollno) return res.status(400).json({ message: 'rollno is required' });
    await assertAcademicCollege(req, 'student', rollno, 'Student');
    const scopedSession = await ExamSession.findOne({ sessionId }).lean();
    if (!scopedSession) return res.status(404).json({ message: 'Exam session not found' });
    await assertAcademicCollege(req, 'semester', scopedSession.semesterId, 'Exam session');

    // A stored available card is not enough: the student must still qualify
    // today. This closes the direct-URL path around holds and eligibility.
    if (req.user.role === 'student') {
      const [student, session, settings] = await Promise.all([
        loadStudent(rollno, req.collegeId),
        ExamSession.findOne({ sessionId }).lean(),
        getSettings()
      ]);
      if (!student) return res.status(404).json({ message: 'Student not found' });
      const registration = await ExamRegistration.findOne({ rollno, sessionId }).lean();
      const state = await admitStateFor(student, session, registration, settings);
      if (state.status === 'On hold') {
        return res.status(409).json({ message: `Admit card is on hold: ${state.reasons[0] || 'contact the Exam Cell'}` });
      }
      if (!['Available', 'Reissued'].includes(state.status)) {
        return res.status(404).json({ message: state.reasons[0] || 'No issued admit card is available' });
      }
    }

    const card = await AdmitCard.findOne({ rollno, sessionId, status: { $in: ['Available', 'Reissued'] } })
      .sort({ version: -1 }).lean();
    if (!card) {
      const held = await AdmitCard.findOne({ rollno, sessionId, status: 'On hold' }).sort({ version: -1 }).lean();
      return res.status(held ? 409 : 404).json({
        message: held ? `Admit card is on hold: ${held.holdReason || 'contact the Exam Cell'}` : 'No issued admit card is available'
      });
    }

    const [session, settings] = await Promise.all([
      ExamSession.findOne({ sessionId }).lean(),
      getSettings()
    ]);
    const snap = card.snapshot || {};
    const lines = [
      { text: snap.institutionName || settings.institutionName || 'Institution', bold: true, size: 15, gap: 22 },
      { text: `${snap.examTitle || settings.examTitle || 'Examination'} — admit card`, gap: 16 },
      { text: String(snap.session || session?.name || sessionId), bold: true, gap: 20 },
      { text: `Name: ${snap.name || card.name}    Roll number: ${rollno}`, bold: true, gap: 16 },
      { text: `Enrolment: ${snap.enrollmentNo || '-'}    Programme: ${snap.programme || '-'}`, gap: 16 },
      { text: `Semester: ${snap.semester || '-'}    Centre: ${snap.centre || '-'}`, gap: 16 },
      { text: `Version: ${card.version}${card.status === 'Reissued' ? ' (revised / latest)' : ''}`, bold: true, gap: 20 },
      { rule: true, gap: 10 },
      { text: 'Papers', bold: true, size: 12, gap: 18 }
    ];
    if (!card.papers.length) lines.push({ text: 'No papers are attached to this card.', gap: 16 });
    card.papers.forEach((paper) => {
      lines.push({
        text: `${paper.paperCode || paper.subjectId} - ${paper.subjectName || paper.subjectId}  |  ${paper.date ? new Date(paper.date).toLocaleDateString('en-IN') : '-'}  |  ${paper.time || '-'}  |  ${paper.venue || '-'}`,
        gap: 16
      });
    });
    lines.push({ rule: true, gap: 10 });
    lines.push({ text: snap.instructions || 'Carry a valid ID and reach the centre before the reporting time.', size: 9, gap: 14 });
    lines.push({ text: `Issued by ${card.issuedBy || 'Exam Cell'} on ${card.issuedAt ? new Date(card.issuedAt).toLocaleDateString('en-IN') : '-'}.`, size: 9, gap: 14 });

    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${pdfFilename(`admit-card-${sessionId}-${rollno}-v${card.version}`)}"`);
    res.send(buildPdf(lines, { title: `Admit card ${sessionId} ${rollno} v${card.version}`, author: settings.institutionName || 'DMS' }));
  } catch (error) {
    sendError(res, error, 'Could not generate admit card PDF');
  }
}

// ---------- Admit card corrections ----------
export async function correctionList(req, res) {
  try {
    let query = {};
    if (req.query.sessionId) {
      const session = await ExamSession.findOne({ sessionId: req.query.sessionId }).lean();
      if (!session) return res.status(404).json({ message: 'Exam session not found' });
      await assertAcademicCollege(req, 'semester', session.semesterId, 'Exam session');
      query = { sessionId: session.sessionId };
    } else {
      const sessions = await ExamSession.find({ semesterId: { $in: await collegeSemesterIds(req) } })
        .select('sessionId -_id').lean();
      query = { sessionId: { $in: sessions.map((s) => s.sessionId) } };
    }
    const rows = await AdmitCardCorrection.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load correction requests');
  }
}

export async function reviewCorrection(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Decision must be Approved or Rejected' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Correction request not found' });
    // The college check comes before anything is changed (MA9): another
    // college's Exam Cell is refused without touching the request.
    const current = await AdmitCardCorrection.findById(req.params.id).lean();
    if (!current) return res.status(404).json({ message: 'Correction request not found' });
    const correctionSession = await ExamSession.findOne({ sessionId: current.sessionId }).lean();
    await assertAcademicCollege(req, 'semester', correctionSession?.semesterId || '', 'Exam session');
    await assertAcademicCollege(req, 'student', current.rollno, 'Student');
    if (current.status !== 'Pending') return res.status(409).json({ message: 'This correction request is already decided', code: 'ALREADY_DECIDED' });
    const blocked = admitCorrectionBlocker(current, status);
    if (blocked) return res.status(blocked.status).json({ message: blocked.message, code: blocked.code });
    const doc = await AdmitCardCorrection.findOneAndUpdate(
      { _id: current._id, status: 'Pending' },
      {
        $set: {
          status,
          remark: String(remark || '').trim(),
          reviewedBy: req.user.identifier,
          reviewedAt: new Date()
        }
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(409).json({ message: 'This correction request is already decided', code: 'ALREADY_DECIDED' });
    await completeAdmitCorrection(doc, status, req);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review correction request');
  }
}

// A photo correction carries the new photo as its uploaded image. That file,
// not the typed text, is what goes on the card (MA10).
const isImagePath = (value) => /^\/uploads\/[^/]+\.(jpe?g|png)$/i.test(String(value || ''));

// Why an admit-card correction cannot be approved, or null. A photo correction
// without an uploaded JPG/PNG has nothing to put on the card.
export function admitCorrectionBlocker(doc, status) {
  if (status === 'Approved' && doc?.field === 'Photo' && !isImagePath(doc.document)) {
    return { status: 409, code: 'PHOTO_REQUIRED', message: 'This photo correction has no uploaded photo. Reject it and ask the student to raise it again with a JPG or PNG photo.' };
  }
  return null;
}

// What follows a decided admit-card correction: an approved one is written to
// the card, which is reissued; the student is told either way. Used by the
// Exam Cell review and by the support desk.
export async function completeAdmitCorrection(doc, status, req) {
  if (status === 'Approved') {
    const card = await AdmitCard.findOne({ rollno: doc.rollno, sessionId: doc.sessionId }).sort({ version: -1 }).lean();
    if (card?.snapshot && Object.keys(card.snapshot).length) {
      const key = {
        Name: 'name', Photo: 'photo', 'Enrolment number': 'enrollmentNo',
        Programme: 'programme', Semester: 'semester', Centre: 'centre'
      }[doc.field];
      if (key) {
        card.snapshot[key] = key === 'photo'
          ? (isImagePath(doc.document) ? doc.document : card.snapshot[key])
          : (doc.requestedValue || card.snapshot[key]);
        await AdmitCard.updateOne({ _id: card._id }, { $set: { snapshot: card.snapshot } });
        await reissueInternal(card, req.user.identifier);
      }
    }
  }
  await notify(
    doc.rollno,
    `Admit card correction ${status.toLowerCase()}`,
    `Your ${doc.field.toLowerCase()} correction (${doc.reference}) was ${status.toLowerCase()}${doc.remark ? `: ${doc.remark}` : '.'}`,
    `/student/exams?sessionId=${encodeURIComponent(doc.sessionId)}&tab=requests`,
    'general',
    req.collegeId || req.user?.collegeId || 'MAIN'
  );
}

async function reissueInternal(card, actor) {
  const [student, settings] = await Promise.all([loadStudent(card.rollno), getSettings()]);
  if (!student) return null;
  const blockers = await eligibilityBlockers(student, settings, resolveCollegeId(student.collegeId));
  // Approved corrections override the values taken from the student record and
  // stay on the record even if the card is now held for another reason.
  return reissueCard(card, actor, { blockers, preserveSnapshot: true });
}
