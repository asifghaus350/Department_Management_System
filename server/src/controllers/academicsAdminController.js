import mongoose from 'mongoose';
import Timetable from '../models/Timetable.js';
import TimetableChange from '../models/TimetableChange.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Notification from '../models/Notification.js';
import { DAY_KEYS, isPublished, isYmd, parseYmd } from '../utils/schedule.js';
import { collegeIdQuery, collegeOwns, resolveCollegeId } from '../middleware/collegeScope.js';
import { sendError } from '../utils/crud.js';
import { recordAuthority } from '../utils/authority.js';
import { validateSchedule, conflictResponse } from '../services/timetableConflictService.js';
import { expireStaleChanges, enrichChanges, cohortStudents } from '../services/timetableChangeService.js';
import { effectiveChangeFilter, isEffectiveChange } from '../services/effectiveTimetable.js';

// HOD works inside their own department (including an acting HOD whose login
// role may be faculty); admin sees the whole college.
const deptScope = (req) => ((req.actingRole || req.user?.role) === 'hod'
  ? req.user?.departmentId || '__none__'
  : null);
const notFound = (res, what) => res.status(404).json({ message: `${what} not found` });

// Students the slot is for (X11); a message already sent is not repeated, but
// an edited change (new message) is announced again (X10).
async function notifyStudents(slot, title, message, createdBy, category = 'general', link = '', recordId = '', collegeId = 'MAIN') {
  const students = await cohortStudents(slot, collegeId);
  if (!students.length) return;
  const existing = await Notification.find({
    recordId: String(recordId || ''),
    category,
    title,
    message,
    recipient: { $in: students.map((s) => s.rollno) },
    collegeId
  }).select('recipient -_id').lean();
  const seen = new Set(existing.map((n) => n.recipient));
  const docs = students.filter((s) => !seen.has(s.rollno)).map((s) => ({
    title, message, audience: 'student', recipient: s.rollno, createdBy, category, link,
    recordId: String(recordId || ''), collegeId
  }));
  if (docs.length) await Notification.insertMany(docs);
}

/* ---------------- One-day timetable changes ---------------- */

// GET /api/hod/timetable-changes?from=&to=
export async function listTimetableChanges(req, res) {
  try {
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    await expireStaleChanges({ college });
    // Without an explicit status filter, list only changes that are in effect
    // (approved / legacy rows). Draft, Pending, Returned and substitute
    // invitations are requests, shown in the change-request workflow instead.
    const query = req.query.status
      ? { collegeId: collegeIdQuery(college), active: { $ne: false } }
      : { collegeId: collegeIdQuery(college), ...effectiveChangeFilter() };
    const dept = deptScope(req);
    if (dept) query.courseId = dept;
    if (isYmd(req.query.from) || isYmd(req.query.to)) {
      query.date = {};
      if (isYmd(req.query.from)) query.date.$gte = req.query.from;
      if (isYmd(req.query.to)) query.date.$lte = req.query.to;
    }
    if (req.query.status) query.status = String(req.query.status);
    if (req.query.type) query.type = String(req.query.type);
    const rows = await TimetableChange.find(query).sort({ date: -1 }).limit(300).lean();
    res.json(await enrichChanges(rows, college));
  } catch (error) {
    sendError(res, error, 'Could not load timetable changes');
  }
}

// POST /api/hod/timetable/:id/changes
// { date, type: Cancelled|Changed|Rescheduled, roomno, substituteFacultyId, newDate, newStartTime, newEndTime, reason }
export async function saveTimetableChange(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Timetable slot');
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    const slot = await Timetable.findById(req.params.id).lean();
    if (!slot || !collegeOwns(college, slot.collegeId)) return notFound(res, 'Timetable slot');
    const dept = deptScope(req);
    if (dept && slot.courseId !== dept) return notFound(res, 'Timetable slot');
    if (!isPublished(slot)) return res.status(400).json({ message: 'Only published classes can be changed for a date' });

    const body = req.body || {};
    const date = parseYmd(body.date);
    if (!date) return res.status(400).json({ message: 'Choose the date of the class' });
    if (DAY_KEYS[date.getDay()] !== slot.day) {
      return res.status(400).json({ message: `This class runs on ${slot.day}. Pick a ${slot.day.toLowerCase()} date.` });
    }
    const type = String(body.type || '');
    if (!['Cancelled', 'Changed', 'Rescheduled'].includes(type)) return res.status(400).json({ message: 'Invalid change type' });
    const reason = String(body.reason || '').trim();
    if (reason.length < 3) return res.status(400).json({ message: 'Please give a reason for the change' });

    const update = {
      slotId: slot._id,
      collegeId: college,
      courseId: slot.courseId,
      semesterId: slot.semesterId,
      date: body.date,
      type,
      reason,
      roomno: '',
      substituteFacultyId: '',
      substituteFacultyName: '',
      newDate: '',
      newStartTime: '',
      newEndTime: '',
      createdBy: req.user.identifier
    };
    if (type !== 'Cancelled') {
      update.roomno = String(body.roomno || '').trim();
      if (body.substituteFacultyId) {
        const sub = await Faculty.findOne({
          facultyId: String(body.substituteFacultyId),
          collegeId: collegeIdQuery(college)
        }).select('facultyId name -_id').lean();
        if (!sub) return res.status(400).json({ message: 'Substitute faculty not found' });
        update.substituteFacultyId = sub.facultyId;
        update.substituteFacultyName = sub.name;
      }
    }
    if (type === 'Changed' && !update.roomno && !update.substituteFacultyId) {
      return res.status(400).json({ message: 'Give a new room or a substitute faculty' });
    }
    if (type === 'Rescheduled') {
      if (!parseYmd(body.newDate) || !String(body.newStartTime || '').trim()) {
        return res.status(400).json({ message: 'New date and start time are required' });
      }
      update.newDate = body.newDate;
      update.newStartTime = String(body.newStartTime).trim();
      update.newEndTime = String(body.newEndTime || '').trim();
    }

    // A change affects one occurrence only: revalidate the effective room,
    // faculty and period without releasing unrelated recurring classes.
    if (type !== 'Cancelled') {
      const occurrenceDate = type === 'Rescheduled' ? update.newDate : update.date;
      const candidate = {
        ...slot,
        roomno: update.roomno || slot.roomno,
        facultyId: update.substituteFacultyId || slot.facultyId,
        startTime: type === 'Rescheduled' ? update.newStartTime : (slot.startTime || ''),
        endTime: type === 'Rescheduled' ? (update.newEndTime || slot.endTime || '') : (slot.endTime || ''),
        time: type === 'Rescheduled'
          ? `${update.newStartTime}${update.newEndTime ? ` - ${update.newEndTime}` : ''}`
          : slot.time,
        day: type === 'Rescheduled' && update.newDate
          ? DAY_KEYS[parseYmd(update.newDate).getDay()]
          : slot.day
      };
      const check = await validateSchedule(candidate, {
        collegeId: college, excludeId: slot._id, stage: 'change', occurrenceDate
      });
      if (!check.ok) {
        return res.status(409).json({
          ...conflictResponse(check, 'Cannot apply change: scheduling conflict detected'),
          date: occurrenceDate
        });
      }
    }

    const activeKey = `occ:${String(slot._id)}|${body.date}`;
    let doc;
    try {
      doc = await TimetableChange.findOneAndUpdate(
      { slotId: slot._id, date: body.date, active: { $ne: false } },
      {
        $set: {
          ...update,
          collegeId: college,
          status: 'Approved',
          active: true,
          activeKey,
          occurrenceKey: `${String(slot._id)}|${body.date}`,
          original: {
            day: slot.day,
            time: slot.time || '',
            startTime: slot.startTime || '',
            endTime: slot.endTime || '',
            roomno: slot.roomno || '',
            facultyId: slot.facultyId || '',
            facultyName: update.substituteFacultyName && false ? '' : (slot.facultyId || ''),
            subjectId: slot.subjectId || '',
            section: slot.section || '',
            labGroup: slot.labGroup || '',
            batch: slot.batch || '',
            classType: slot.classType || 'Lecture'
          },
          requestedBy: req.user.identifier,
          requestedByRole: dept ? 'hod' : (req.actingRole || req.user.role),
          decisionBy: req.user.identifier,
          decisionRole: req.actingRole || req.user.role,
          reviewedBy: req.user.identifier,
          reviewedAt: new Date(),
          activatedAt: new Date(),
          updatedBy: req.user.identifier
        }
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(409).json({ message: 'An active timetable change already exists for this class occurrence' });
      }
      throw error;
    }

    await recordAuthority(req, {
      action: 'timetable-change-applied',
      entityType: 'TimetableChange',
      entityId: String(doc._id),
      decisionBy: req.user.identifier,
      fromStatus: '',
      toStatus: 'Approved',
      comment: `${type} applied for ${body.date}`,
      departmentId: slot.courseId || req.user.departmentId || '',
      reference: String(doc._id),
      requestId: String(doc._id),
      timetableId: String(slot._id),
      originalOccurrence: `${String(slot._id)}|${body.date}`,
      previousValues: null,
      updatedValues: { type, date: body.date, roomno: update.roomno, substituteFacultyId: update.substituteFacultyId, newDate: update.newDate, newStartTime: update.newStartTime, newEndTime: update.newEndTime, reason },
      reason,
      effectiveRole: req.actingRole || req.user.role
    });

    const subject = await Subject.findOne({ subjectId: slot.subjectId }).select('name -_id').lean();
    const label = `${subject?.name || slot.subjectId || 'Class'} on ${new Date(date).toLocaleDateString('en-IN')} (${slot.time})`;
    const what = type === 'Cancelled'
      ? 'is cancelled'
      : type === 'Rescheduled'
        ? `is moved to ${new Date(parseYmd(update.newDate)).toLocaleDateString('en-IN')} ${update.newStartTime}`
        : [update.roomno && `will be held in room ${update.roomno}`, update.substituteFacultyName && `will be taken by ${update.substituteFacultyName}`]
          .filter(Boolean).join(' and ');
    await notifyStudents(slot,
      `Timetable change: ${subject?.name || slot.subjectId || 'class'}`, `${label} ${what}. ${reason}`, req.user.identifier,
      'class-reschedule', `/student/timetable?change=${encodeURIComponent(String(doc._id))}`, String(doc._id), college);

    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save timetable change');
  }
}

// DELETE /api/hod/timetable-changes/:id
export async function removeTimetableChange(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Change');
    const college = resolveCollegeId(req.collegeId ?? req.user?.collegeId);
    const query = { _id: req.params.id, collegeId: collegeIdQuery(college) };
    const dept = deptScope(req);
    if (dept) query.courseId = dept;
    const before = await TimetableChange.findOne(query).lean();
    if (!before) return notFound(res, 'Change');
    // Only an effective change can be undone here. Requests still in review
    // (Draft/Pending/Returned/AwaitingSubstituteAcceptance) go through the
    // review, withdraw or reverse workflow so owners and substitutes are notified.
    if (!isEffectiveChange({ status: before.status })) {
      return res.status(409).json({
        message: 'This request is still in the review workflow. Review or withdraw it instead.',
        code: 'INVALID_TRANSITION'
      });
    }
    const doc = await TimetableChange.findOneAndUpdate(
      { _id: before._id, active: { $ne: false } },
      {
        $set: {
          status: 'Withdrawn',
          active: false,
          activeKey: '',
          withdrawnBy: req.user.identifier,
          withdrawnAt: new Date(),
          updatedBy: req.user.identifier
        }
      },
      { new: true }
    ).lean();
    if (!doc) return notFound(res, 'Change');
    await recordAuthority(req, {
      action: 'timetable-change-withdrawn',
      entityType: 'TimetableChange',
      entityId: String(doc._id),
      decisionBy: req.user.identifier,
      fromStatus: before.status || 'Approved',
      toStatus: 'Withdrawn',
      comment: 'Change withdrawn; regular class applies again',
      departmentId: doc.courseId || req.user.departmentId || '',
      reference: String(doc._id),
      requestId: String(doc._id),
      timetableId: String(doc.slotId || ''),
      originalOccurrence: doc.occurrenceKey || `${String(doc.slotId)}|${doc.date}`,
      previousValues: { type: before.type, status: before.status || 'Approved' },
      updatedValues: { status: 'Withdrawn' },
      effectiveRole: req.actingRole || req.user.role
    });
    // X5: the students who were told about the change are told it is undone.
    try {
      const slot = doc.slotId && mongoose.isValidObjectId(doc.slotId) ? await Timetable.findById(doc.slotId).lean() : null;
      if (slot) {
        const subject = await Subject.findOne({ subjectId: slot.subjectId }).select('name -_id').lean();
        const name = subject?.name || slot.subjectId || 'class';
        const when = doc.date ? new Date(parseYmd(doc.date)).toLocaleDateString('en-IN') : '';
        await notifyStudents(slot, `Class restored: ${name}`,
          `The ${String(before.type || 'timetable').toLowerCase()} change for ${name}${when ? ` on ${when}` : ''} (${slot.time || ''}) has been withdrawn. The regular class applies again.`,
          req.user.identifier, 'class-reschedule', '/student/timetable', String(doc._id), college);
      }
    } catch (error) {
      console.error('Could not notify students that a timetable change was withdrawn:', error.message);
    }
    res.json({ message: 'Change removed. The regular class applies again.' });
  } catch (error) {
    sendError(res, error, 'Could not remove change');
  }
}

/* ---------------- Elective registrations ---------------- */

async function scopedSemesters(req) {
  const dept = deptScope(req);
  return Semester.find(dept ? { courseId: dept } : {}).sort({ semesterId: 1 }).lean();
}

// GET /api/hod/electives?semesterId=&status=
export async function listElectiveRegistrations(req, res) {
  try {
    const semesters = await scopedSemesters(req);
    const ids = semesters.map((s) => s.semesterId);
    const query = { semesterId: { $in: ids } };
    if (req.query.semesterId) query.semesterId = ids.includes(req.query.semesterId) ? req.query.semesterId : '__none__';
    if (req.query.status) query.status = req.query.status;
    const rows = await ElectiveRegistration.find(query).sort({ status: 1, createdAt: -1 }).limit(500).lean();
    const [students, subjects, electiveCounts] = await Promise.all([
      Student.find({ rollno: { $in: rows.map((r) => r.rollno) } }).select('rollno name section -_id').lean(),
      Subject.find({ subjectId: { $in: rows.map((r) => r.subjectId) } }).select('subjectId name electiveGroup -_id').lean(),
      Subject.aggregate([{ $match: { semesterId: { $in: ids }, type: 'Elective' } }, { $group: { _id: '$semesterId', n: { $sum: 1 } } }])
    ]);
    const st = Object.fromEntries(students.map((s) => [s.rollno, s]));
    const sub = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    const counts = Object.fromEntries(electiveCounts.map((c) => [c._id, c.n]));
    res.json({
      semesters: semesters.map((s) => ({
        semesterId: s.semesterId,
        name: s.name,
        electiveSelectionOpen: Boolean(s.electiveSelectionOpen),
        electiveDeadline: s.electiveDeadline,
        electives: counts[s.semesterId] || 0
      })),
      rows: rows.map((r) => ({
        ...r,
        studentName: st[r.rollno]?.name || r.rollno,
        section: st[r.rollno]?.section || '',
        subjectName: sub[r.subjectId]?.name || r.subjectId
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load elective registrations');
  }
}

// PUT /api/hod/electives/:id/review { status, remark }
export async function reviewElectiveRegistration(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Registration');
    const { status } = req.body;
    const remark = String(req.body.remark || '').trim();
    if (!['Approved', 'Rejected'].includes(status)) return res.status(400).json({ message: 'Invalid status' });
    if (status === 'Rejected' && remark.length < 3) return res.status(400).json({ message: 'Give a reason for rejecting' });
    const doc = await ElectiveRegistration.findById(req.params.id);
    if (!doc) return notFound(res, 'Registration');
    const ids = (await scopedSemesters(req)).map((s) => s.semesterId);
    if (!ids.includes(doc.semesterId)) return notFound(res, 'Registration');

    if (status === 'Approved') {
      const clash = await ElectiveRegistration.findOne({
        _id: { $ne: doc._id }, rollno: doc.rollno, semesterId: doc.semesterId, electiveGroup: doc.electiveGroup, status: 'Approved'
      }).lean();
      if (clash) return res.status(409).json({ message: `Student already has ${clash.subjectId} approved in this group` });
    }
    doc.status = status;
    doc.remark = remark;
    doc.reviewedBy = req.user.identifier;
    doc.reviewedAt = new Date();
    await doc.save();
    await Notification.create({
      title: `Elective ${status.toLowerCase()}`,
      message: `Your elective choice ${doc.subjectId} was ${status.toLowerCase()}.${remark ? ` ${remark}` : ''}`,
      audience: 'student',
      recipient: doc.rollno,
      link: '/student/subjects#electives',
      collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
      createdBy: req.user.identifier
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review registration');
  }
}

// PUT /api/hod/electives/window { semesterId, open, deadline }
export async function saveElectiveWindow(req, res) {
  try {
    const { semesterId, open, deadline } = req.body;
    const semester = (await scopedSemesters(req)).find((s) => s.semesterId === semesterId);
    if (!semester) return notFound(res, 'Semester');
    const deadlineDate = deadline ? new Date(deadline) : null;
    if (deadline && Number.isNaN(deadlineDate.getTime())) return res.status(400).json({ message: 'Invalid deadline' });
    const doc = await Semester.findOneAndUpdate(
      { semesterId },
      { $set: { electiveSelectionOpen: Boolean(open), electiveDeadline: deadlineDate } },
      { new: true }
    ).lean();
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save elective window');
  }
}
