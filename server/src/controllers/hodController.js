import TeachingAllocation from '../models/TeachingAllocation.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import AttendanceReminder from '../models/AttendanceReminder.js';
import MarkSheetReview from '../models/MarkSheetReview.js';
import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import Course from '../models/Course.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import Timetable from '../models/Timetable.js';
import Attendance from '../models/Attendance.js';
import Announcement from '../models/Announcement.js';
import MarkSheet from '../models/MarkSheet.js';
import ResultScheme from '../models/ResultScheme.js';
import LeaveRequest from '../models/LeaveRequest.js';
import CertificateRequest from '../models/CertificateRequest.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import { defaultScheme } from '../utils/grades.js';
import { sendError } from '../utils/crud.js';

const todayStart = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};
const dateParam = (value) => (value ? new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`) : todayStart());

async function deptContext(req) {
  const departmentId = req.user.departmentId;
  const semesters = await Semester.find({ courseId: departmentId })
    .select('semesterId name courseId -_id')
    .lean();
  const semesterIds = semesters.map((s) => s.semesterId);
  const subjects = await Subject.find({ semesterId: { $in: semesterIds } }).lean();
  const subjectIds = subjects.map((s) => s.subjectId);
  const subjectMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
  const faculty = await Faculty.find({ departmentId })
    .select('facultyId name qualification -_id')
    .lean();
  const facultyMap = Object.fromEntries(faculty.map((f) => [f.facultyId, f.name]));
  return { departmentId, semesters, semesterIds, subjects, subjectIds, subjectMap, faculty, facultyMap };
}

const decorateAllocation = (a, ctx) => ({
  ...a,
  facultyName: a.facultyName || ctx.facultyMap[a.facultyId] || a.facultyId,
  subjectName: a.subjectName || ctx.subjectMap[a.subjectId]?.name || a.subjectId
});

/* ---------------- Overview: the three HOD questions ---------------- */

export async function hodOverview(req, res) {
  try {
    const ctx = await deptContext(req);
    const date = dateParam(req.query.date);

    const [allocations, pendingAllocations, timetable, pendingTimetable, corrections, pendingLeaves, pendingCertificates, pendingProfileRequests] =
      await Promise.all([
        TeachingAllocation.find({ courseId: ctx.departmentId, status: 'Approved' }).lean(),
        TeachingAllocation.countDocuments({ courseId: ctx.departmentId, status: 'Proposed' }),
        Timetable.find({ courseId: ctx.departmentId, semesterId: { $in: ctx.semesterIds } }).lean(),
        Timetable.countDocuments({ courseId: ctx.departmentId, status: 'Pending' }),
        AttendanceCorrection.find({ status: 'Pending' }).lean(),
        LeaveRequest.find({ departmentId: ctx.departmentId, status: 'Pending' }).lean(),
        CertificateRequest.find({ courseId: ctx.departmentId, status: 'Pending' }).lean(),
        ProfileChangeRequest.find({ status: 'pending' }).lean()
      ]);

    const deptStudentIds = new Set(
      (await Student.find({ courseId: ctx.departmentId }).select('rollno -_id').lean()).map((s) => s.rollno)
    );
    const deptFacultyIds = new Set(ctx.faculty.map((f) => f.facultyId));
    const scopedProfileRequests = pendingProfileRequests.filter((r) =>
      deptStudentIds.has(r.identifier) || deptFacultyIds.has(r.identifier)
    );

    const decorated = allocations.map((a) => decorateAllocation(a, ctx));

    // Who teaches whom — grouped by semester -> section -> subject.
    const teachingMap = {};
    decorated.forEach((a) => {
      const sem = a.semesterId || 'Unassigned';
      const sec = a.section || 'All';
      (teachingMap[sem] ||= {});
      (teachingMap[sem][sec] ||= []).push(a);
    });
    const classesPerFaculty = {};
    decorated.forEach((a) => {
      classesPerFaculty[a.facultyId] = (classesPerFaculty[a.facultyId] || 0) + 1;
    });
    const allocatedSubjectIds = new Set(decorated.map((a) => a.subjectId));
    const vacantSubjects = ctx.subjects.filter((s) => !allocatedSubjectIds.has(s.subjectId));

    // Pending work: registers not submitted today, missing marksheets, timetable to review.
    const registerStatus = await Promise.all(
      decorated.map(async (a) => {
        const studentsInScope = await Student.countDocuments({
          semesterId: a.semesterId,
          ...(a.section ? { section: a.section } : {})
        });
        const marked = await Attendance.countDocuments({
          subjectId: a.subjectId,
          attendanceDate: { $gte: date, $lt: new Date(date.getTime() + 86400000) }
        });
        return {
          ...a,
          students: studentsInScope,
          marked,
          status: marked >= studentsInScope && studentsInScope > 0 ? 'Submitted' : 'Pending'
        };
      })
    );
    const pendingRegisters = registerStatus.filter((r) => r.status === 'Pending' && r.students > 0);

    const sheets = await MarkSheet.find({ subjectId: { $in: ctx.subjectIds } }).lean();
    const submittedSubjects = new Set(sheets.filter((s) => s.status === 'Submitted').map((s) => s.subjectId));
    const missingMarks = ctx.subjects.filter((s) => !submittedSubjects.has(s.subjectId));
    const returnedSheets = await MarkSheetReview.find({ action: 'Returned', subjectId: { $in: ctx.subjectIds } })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();

    // Concrete approval items with labels for the dashboard.
    const approvals = [
      ...(await TeachingAllocation.find({ courseId: ctx.departmentId, status: 'Proposed' }).lean())
        .map((a) => ({ type: 'Teaching allocation', id: a._id, label: `${decorateAllocation(a, ctx).facultyName} → ${decorateAllocation(a, ctx).subjectName}`, detail: `${a.semesterId} · ${a.section || 'All'}` })),
      ...(await Timetable.find({ courseId: ctx.departmentId, status: 'Pending' }).lean())
        .map((t) => ({ type: 'Timetable', id: t._id, label: `${ctx.subjectMap[t.subjectId]?.name || t.subjectId}`, detail: `${t.day} ${t.time} · Room ${t.roomno || '—'}` })),
      ...corrections.map((c) => ({ type: 'Attendance correction', id: c._id, label: `${c.rollno} · ${c.oldStatus} → ${c.newStatus}`, detail: c.reason })),
      ...pendingLeaves.map((r) => ({ type: 'Leave / OD', id: r._id, label: `${r.applicantName}`, detail: r.reason })),
      ...pendingCertificates.map((r) => ({ type: 'Certificate', id: r._id, label: `${r.studentName} · ${r.type}`, detail: r.purpose || '' })),
      ...scopedProfileRequests.map((r) => ({ type: 'Profile change', id: r._id, label: `${r.identifier} · ${r.field}`, detail: r.reason || '' }))
    ];

    res.json({
      department: (await Course.findOne({ courseId: ctx.departmentId }).select('name -_id').lean())?.name || ctx.departmentId,
      date: date.toISOString().slice(0, 10),
      teachingMap,
      classesPerFaculty,
      vacantSubjects,
      allocations: decorated,
      pendingRegisters,
      missingMarks,
      returnedSheets,
      approvals,
      stats: {
        faculty: ctx.faculty.length,
        students: await Student.countDocuments({ courseId: ctx.departmentId }),
        subjects: ctx.subjects.length,
        labs: await Timetable.countDocuments({ courseId: ctx.departmentId, classType: 'Lab' }),
        pendingAllocations,
        pendingTimetable,
        pendingRegisters: pendingRegisters.length,
        pendingCorrections: corrections.length,
        missingMarks: missingMarks.length,
        approvals: approvals.length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load HOD overview');
  }
}

/* ---------------- Teaching allocation ---------------- */

export async function listAllocations(req, res) {
  try {
    const ctx = await deptContext(req);
    const query = { courseId: ctx.departmentId };
    if (req.query.status) query.status = req.query.status;
    const rows = await TeachingAllocation.find(query).sort({ createdAt: -1 }).lean();
    res.json(rows.map((a) => decorateAllocation(a, ctx)));
  } catch (error) {
    sendError(res, error, 'Could not fetch allocations');
  }
}

export async function createAllocation(req, res) {
  try {
    const ctx = await deptContext(req);
    const body = req.body;
    if (!body.facultyId || !body.subjectId || !body.semesterId) {
      return res.status(400).json({ message: 'facultyId, subjectId and semesterId are required' });
    }
    const doc = await TeachingAllocation.create({
      ...body,
      courseId: ctx.departmentId,
      facultyName: ctx.facultyMap[body.facultyId] || body.facultyName || body.facultyId,
      subjectName: ctx.subjectMap[body.subjectId]?.name || body.subjectName || body.subjectId,
      batch: body.batch || '',
      section: body.section || '',
      status: body.status || 'Proposed',
      createdBy: req.user.identifier,
      startDate: body.startDate ? new Date(body.startDate) : undefined,
      approvedBy: body.status === 'Approved' ? req.user.identifier : undefined,
      approvedAt: body.status === 'Approved' ? new Date() : undefined
    });
    if (doc.status === 'Approved') await syncFacultySubject(doc);
    res.status(201).json({ ...doc.toObject(), facultyName: doc.facultyName, subjectName: doc.subjectName });
  } catch (error) {
    sendError(res, error, 'Could not create allocation');
  }
}

async function syncFacultySubject(allocation) {
  await FacultySubject.findOneAndUpdate(
    { facultyId: allocation.facultyId, subjectId: allocation.subjectId },
    {
      $set: {
        facultyId: allocation.facultyId,
        subjectId: allocation.subjectId,
        semesterId: allocation.semesterId,
        courseId: allocation.courseId
      }
    },
    { upsert: true, new: true }
  );
}

export async function reviewAllocation(req, res) {
  try {
    const { status, remark, startDate } = req.body;
    if (!['Approved', 'Rejected', 'Replaced'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    const allocation = await TeachingAllocation.findById(req.params.id);
    if (!allocation) return res.status(404).json({ message: 'Allocation not found' });

    if (status === 'Approved') {
      await TeachingAllocation.updateMany(
        {
          _id: { $ne: allocation._id },
          courseId: allocation.courseId,
          facultyId: allocation.facultyId,
          subjectId: allocation.subjectId,
          section: allocation.section || '',
          status: 'Approved'
        },
        { $set: { status: 'Replaced' } }
      );
      await syncFacultySubject(allocation);
    }
    allocation.status = status;
    allocation.remark = remark || '';
    allocation.approvedBy = req.user.identifier;
    allocation.approvedAt = new Date();
    if (startDate) allocation.startDate = new Date(startDate);
    await allocation.save();
    res.json(allocation);
  } catch (error) {
    sendError(res, error, 'Could not review allocation');
  }
}

export async function removeAllocation(req, res) {
  try {
    const doc = await TeachingAllocation.findByIdAndDelete(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Allocation not found' });
    res.json({ message: 'Allocation removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove allocation');
  }
}

// Faculty view: approved allocations + their timetable slots for "My Subjects".
export async function facultyAllocations(req, res) {
  try {
    const allocations = await TeachingAllocation.find({
      facultyId: req.user.identifier,
      status: 'Approved'
    }).lean();
    const slots = await Timetable.find({
      subjectId: { $in: allocations.map((a) => a.subjectId) },
      status: 'Approved'
    }).lean();
    res.json({ allocations, slots });
  } catch (error) {
    sendError(res, error, 'Could not load your subjects');
  }
}

/* ---------------- Timetable & labs (review + clash detection) ---------------- */

export async function hodTimetable(req, res) {
  try {
    const ctx = await deptContext(req);
    const [slots, allocations] = await Promise.all([
      Timetable.find({
        courseId: ctx.departmentId,
        semesterId: { $in: ctx.semesterIds }
      }).lean(),
      TeachingAllocation.find({ courseId: ctx.departmentId, status: 'Approved' }).lean()
    ]);
    const facultyBySubject = {};
    allocations.forEach((a) => {
      (facultyBySubject[a.subjectId] ||= []).push(a.facultyId);
    });

    const enriched = slots.map((slot) => ({
      ...slot,
      subjectName: ctx.subjectMap[slot.subjectId]?.name || slot.subjectId || '—',
      facultyName: (facultyBySubject[slot.subjectId] || [])
        .map((id) => ctx.facultyMap[id] || id)
        .join(', ') || 'Not allotted'
    }));

    // Clashes: same day+time+room, or same day+time+section with different subjects.
    const clashes = [];
    const roomMap = {};
    const sectionMap = {};
    enriched.forEach((slot) => {
      const roomKey = `${slot.day}|${slot.time}|${String(slot.roomno || '').toUpperCase()}`;
      if (slot.roomno) {
        (roomMap[roomKey] ||= []).push(slot);
      }
      const secKey = `${slot.day}|${slot.time}|${slot.semesterId}|${String(slot.section || '').toUpperCase()}`;
      (sectionMap[secKey] ||= []).push(slot);
    });
    Object.values(roomMap).forEach((group) => {
      if (group.length > 1 && new Set(group.map((s) => s.subjectId)).size > 1) {
        clashes.push({ kind: 'Room clash', detail: `${group[0].day} ${group[0].time} · Room ${group[0].roomno}`, slots: group.map((s) => s._id) });
      }
    });
    Object.values(sectionMap).forEach((group) => {
      if (group.length > 1 && new Set(group.map((s) => s.subjectId)).size > 1) {
        clashes.push({ kind: 'Section clash', detail: `${group[0].day} ${group[0].time} · ${group[0].semesterId} ${group[0].section || ''}`, slots: group.map((s) => s._id) });
      }
    });

    const order = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
    enriched.sort((a, b) => order.indexOf(a.day) - order.indexOf(b.day) || a.time.localeCompare(b.time));

    res.json({
      slots: enriched,
      clashes,
      stats: {
        total: enriched.length,
        labs: enriched.filter((s) => s.classType === 'Lab').length,
        pending: enriched.filter((s) => s.status === 'Pending').length,
        approved: enriched.filter((s) => s.status === 'Approved').length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load department timetable');
  }
}

export async function reviewTimetableSlot(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Pending', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    const doc = await Timetable.findByIdAndUpdate(
      req.params.id,
      {
        status,
        remark: remark || '',
        approvedBy: status === 'Approved' ? req.user.identifier : '',
        approvedAt: status === 'Approved' ? new Date() : null
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Timetable slot not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review timetable slot');
  }
}

/* ---------------- Attendance registers, reminders and corrections ---------------- */

export async function attendanceRegisters(req, res) {
  try {
    const ctx = await deptContext(req);
    const date = dateParam(req.query.date);
    const allocations = await TeachingAllocation.find({
      courseId: ctx.departmentId,
      status: 'Approved'
    }).lean();

    const rows = await Promise.all(allocations.map(async (a) => {
      const studentQuery = { semesterId: a.semesterId };
      if (a.section) studentQuery.section = a.section;
      const [students, marked] = await Promise.all([
        Student.countDocuments(studentQuery),
        Attendance.countDocuments({
          subjectId: a.subjectId,
          attendanceDate: { $gte: date, $lt: new Date(date.getTime() + 86400000) }
        })
      ]);
      const allocation = decorateAllocation(a, ctx);
      return {
        ...allocation,
        students,
        marked,
        status: students > 0 && marked >= students ? 'Submitted' : 'Pending'
      };
    }));

    const reminders = await AttendanceReminder.find({ date, sentBy: req.user.identifier })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();
    res.json({ date: date.toISOString().slice(0, 10), rows, reminders });
  } catch (error) {
    sendError(res, error, 'Could not load attendance registers');
  }
}

export async function remindAttendance(req, res) {
  try {
    const ctx = await deptContext(req);
    const { allocationId, date, message } = req.body;
    const allocation = await TeachingAllocation.findById(allocationId);
    if (!allocation || allocation.courseId !== ctx.departmentId) {
      return res.status(404).json({ message: 'Allocation not found in your department' });
    }
    const doc = await AttendanceReminder.create({
      facultyId: allocation.facultyId,
      facultyName: ctx.facultyMap[allocation.facultyId] || allocation.facultyId,
      subjectId: allocation.subjectId,
      semesterId: allocation.semesterId,
      section: allocation.section || '',
      date: dateParam(date),
      message: message || 'Please submit the attendance register for this class.',
      sentBy: req.user.identifier
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not send reminder');
  }
}

export async function listCorrections(req, res) {
  try {
    const ctx = await deptContext(req);
    const query = {};
    if (req.query.status) query.status = req.query.status;
    const facultyIds = new Set(ctx.faculty.map((f) => f.facultyId));
    const rows = (await AttendanceCorrection.find(query).sort({ createdAt: -1 }).lean())
      .filter((c) => facultyIds.has(c.facultyId) || ctx.subjectIds.includes(c.subjectId));
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch corrections');
  }
}

export async function reviewCorrection(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Approved', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    const doc = await AttendanceCorrection.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Correction request not found' });
    if (doc.status !== 'Pending') {
      return res.status(400).json({ message: 'This request is already reviewed' });
    }
    if (status === 'Approved') {
      await Attendance.findOneAndUpdate(
        {
          rollno: doc.rollno,
          subjectId: doc.subjectId,
          attendanceDate: doc.attendanceDate
        },
        { $set: { status: doc.newStatus } },
        { sort: { createdAt: -1 } }
      );
    }
    doc.status = status;
    doc.remark = remark || '';
    doc.reviewedBy = req.user.identifier;
    doc.reviewedAt = new Date();
    await doc.save();
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review correction');
  }
}

// Faculty raises a correction request with a reason — HOD decision is recorded.
export async function requestCorrection(req, res) {
  try {
    const { rollno, subjectId, attendanceDate, oldStatus, newStatus, reason, semesterId, section } = req.body;
    if (!rollno || !subjectId || !attendanceDate || !oldStatus || !newStatus || !reason) {
      return res.status(400).json({ message: 'All correction fields are required' });
    }
    const faculty = await Faculty.findOne({ facultyId: req.user.identifier }).select('name -_id').lean();
    const doc = await AttendanceCorrection.create({
      facultyId: req.user.identifier,
      facultyName: faculty?.name || req.user.name,
      rollno,
      subjectId,
      semesterId: semesterId || '',
      section: section || '',
      attendanceDate: new Date(attendanceDate),
      oldStatus,
      newStatus,
      reason
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit correction request');
  }
}

export async function myCorrections(req, res) {
  try {
    res.json(await AttendanceCorrection.find({ facultyId: req.user.identifier }).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch your correction requests');
  }
}

/* ---------------- Internal exams & marks ---------------- */

export async function marksOverview(req, res) {
  try {
    const ctx = await deptContext(req);
    const sheets = await MarkSheet.find({ subjectId: { $in: ctx.subjectIds } }).lean();
    const reviews = await MarkSheetReview.find({ subjectId: { $in: ctx.subjectIds } })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    const submittedIds = new Set(sheets.filter((s) => s.status === 'Submitted').map((s) => s.subjectId));
    const schemes = await ResultScheme.find({ semesterId: { $in: ctx.semesterIds } }).lean();
    const schemeMap = Object.fromEntries(schemes.map((s) => [s.semesterId, s]));

    const rows = ctx.subjects.map((subject) => {
      const sheet = sheets.find((s) => s.subjectId === subject.subjectId);
      const scheme = schemeMap[subject.semesterId] || defaultScheme(subject.semesterId);
      const evaluated = (sheet?.entries || []).map((entry) => {
        const max = scheme.components.reduce((n, c) => n + c.max, 0);
        const parts = scheme.components.map((c) => ({
          key: c.key,
          score: entry?.scores?.get ? entry.scores.get(c.key) : entry?.scores?.[c.key] ?? null
        }));
        const total = parts.reduce((n, p) => n + (Number(p.score) || 0), 0);
        return { total, percentage: max ? Math.round((total / max) * 1000) / 10 : 0 };
      });
      const latestReview = reviews.find((r) => r.subjectId === subject.subjectId);
      return {
        subjectId: subject.subjectId,
        subjectName: subject.name,
        semesterId: subject.semesterId,
        section: subject.section || '',
        status: sheet?.status || 'Not started',
        entered: sheet?.entries?.length || 0,
        average: evaluated.length
          ? Math.round((evaluated.reduce((n, e) => n + e.percentage, 0) / evaluated.length) * 10) / 10
          : 0,
        submittedAt: sheet?.submittedAt,
        lastReview: latestReview || null,
        internalPublished: Boolean(scheme.internalPublished)
      };
    }).sort((a, b) => String(a.semesterId).localeCompare(String(b.semesterId), undefined, { numeric: true }) || a.subjectId.localeCompare(b.subjectId));

    res.json({
      rows,
      reviews,
      stats: {
        submitted: rows.filter((r) => r.status === 'Submitted').length,
        missing: rows.filter((r) => r.status === 'Not started').length,
        returned: rows.filter((r) => r.lastReview?.action === 'Returned').length
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load marks overview');
  }
}

export async function verifyMarksheet(req, res) {
  try {
    const { subjectId, semesterId, action, comment } = req.body;
    if (!subjectId || !semesterId || !['Verified', 'Returned'].includes(action)) {
      return res.status(400).json({ message: 'subjectId, semesterId and action are required' });
    }
    const sheet = await MarkSheet.findOne({ subjectId });
    if (!sheet) return res.status(404).json({ message: 'Mark sheet not found' });
    if (action === 'Returned') {
      sheet.status = 'Draft';
      sheet.submittedAt = null;
      await sheet.save();
    }
    const review = await MarkSheetReview.create({
      subjectId,
      semesterId,
      facultyId: sheet.updatedBy || '',
      action,
      comment: comment || '',
      reviewedBy: req.user.identifier
    });
    res.status(201).json({ ...review.toObject(), sheetStatus: sheet.status });
  } catch (error) {
    sendError(res, error, 'Could not review mark sheet');
  }
}

export async function publishInternalResults(req, res) {
  try {
    const { semesterId, publish } = req.body;
    if (!semesterId) return res.status(400).json({ message: 'semesterId is required' });
    const value = publish !== false;
    const doc = await ResultScheme.findOneAndUpdate(
      { semesterId },
      {
        $set: {
          internalPublished: value,
          internalPublishedAt: value ? new Date() : null
        }
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ ...doc, message: value ? 'Internal results published' : 'Internal results unpublished' });
  } catch (error) {
    sendError(res, error, 'Could not publish internal results');
  }
}

/* ---------------- Notices and requests ---------------- */

export async function listHodNotices(req, res) {
  try {
    const rows = await Announcement.find({
      $or: [{ audienceScope: 'all' }, { departmentId: req.user.departmentId }]
    }).sort({ date: -1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch notices');
  }
}

export async function createHodNotice(req, res) {
  try {
    const { title, content, scope = 'department', batch = '', section = '', date } = req.body;
    if (!content) return res.status(400).json({ message: 'Content is required' });
    const doc = await Announcement.create({
      title: title || 'Department notice',
      content,
      courseId: req.user.departmentId,
      audienceScope: scope,
      departmentId: req.user.departmentId,
      batch,
      section,
      date: date ? new Date(date) : new Date()
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not publish notice');
  }
}

export async function hodRequests(req, res) {
  try {
    const ctx = await deptContext(req);
    const studentIds = new Set(
      (await Student.find({ courseId: ctx.departmentId }).select('rollno -_id').lean()).map((s) => s.rollno)
    );
    const facultyIds = new Set(ctx.faculty.map((f) => f.facultyId));
    const [leaves, certificates, profiles, corrections] = await Promise.all([
      LeaveRequest.find({ departmentId: ctx.departmentId, status: 'Pending' }).lean(),
      CertificateRequest.find({ courseId: ctx.departmentId, status: 'Pending' }).lean(),
      ProfileChangeRequest.find({ status: 'pending' }).lean(),
      AttendanceCorrection.find({ status: 'Pending' }).lean()
    ]);
    const profileRows = profiles.filter((r) => studentIds.has(r.identifier) || facultyIds.has(r.identifier));
    const correctionRows = corrections.filter((c) => facultyIds.has(c.facultyId) || ctx.subjectIds.includes(c.subjectId));

    res.json({
      leave: leaves,
      certificates,
      profiles: profileRows,
      corrections: correctionRows
    });
  } catch (error) {
    sendError(res, error, 'Could not load department requests');
  }
}
