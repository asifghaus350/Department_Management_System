import Student from '../models/Student.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import AcademicRoom from '../models/AcademicRoom.js';
import Faculty from '../models/Faculty.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import FacultySubject from '../models/FacultySubject.js';
import Timetable from '../models/Timetable.js';
import SharedFacultyRequest from '../models/SharedFacultyRequest.js';
import LabBooking from '../models/LabBooking.js';
import { collegeOf, recordAuthority, reference } from '../utils/authority.js';
import { findClash, sortByDayTime } from '../utils/clash.js';
import { sendError } from '../utils/crud.js';
import { ensureAllocation, syncFacultySubject } from '../services/teachingScope.js';
import { emitSync } from '../realtime/index.js';

const text = (value) => String(value ?? '').trim();

/** Enrolled students for one class list (semester + section + lab group). */
export async function classList(req, res) {
  try {
    const query = {};
    if (req.query.semesterId) query.semesterId = req.query.semesterId;
    if (req.query.section) query.section = req.query.section;
    if (req.query.labGroup) query.labGroup = req.query.labGroup;
    if (req.query.courseId) query.courseId = req.query.courseId;
    const students = await Student.find(query)
      .select('rollno name courseId semesterId section labGroup enrolmentStatus -_id')
      .sort({ rollno: 1 }).lean();
    res.json({
      filters: query,
      count: students.length,
      students,
      grouped: {
        bySection: Object.fromEntries(
          [...new Set(students.map((s) => s.section || '-'))].map((section) => [
            section, students.filter((s) => (s.section || '-') === section).length
          ])
        ),
        byLabGroup: Object.fromEntries(
          [...new Set(students.map((s) => s.labGroup || '-'))].map((group) => [
            group, students.filter((s) => (s.labGroup || '-') === group).length
          ])
        )
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not build class list');
  }
}

/** Rooms / labs maintained from the same setup catalogue as the timetable. */
export async function rooms(req, res) {
  try {
    if (req.method === 'GET') {
      return res.json(await AcademicRoom.find({
        collegeId: { $in: [collegeOf(req), 'MAIN', ''] }
      }).sort({ roomNo: 1 }).lean());
    }
    const roomNo = text(req.body.roomNo);
    if (!roomNo) return res.status(400).json({ message: 'roomNo is required' });
    const doc = await AcademicRoom.findOneAndUpdate(
      { collegeId: collegeOf(req), roomNo },
      {
        $set: {
          name: text(req.body.name), type: req.body.type || 'Classroom',
          building: text(req.body.building), floor: text(req.body.floor),
          capacity: Number(req.body.capacity) || 0,
          facilities: text(req.body.facilities), status: req.body.status || 'Active'
        },
        $setOnInsert: { createdBy: req.user.identifier }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean();
    await recordAuthority(req, {
      action: 'maintain-room', entityType: 'AcademicRoom', entityId: roomNo,
      decisionBy: req.body.authority || req.user.identifier, toStatus: doc.status
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not maintain rooms');
  }
}

/** Approved subject catalogue (code/name/credits/type/syllabus version). */
export async function approvedSubjects(req, res) {
  try {
    const query = { status: 'Active' };
    if (req.query.semesterId) query.semesterId = req.query.semesterId;
    if (req.query.courseId) {
      const semesters = await Semester.find({ courseId: req.query.courseId }).select('semesterId -_id').lean();
      query.semesterId = { $in: semesters.map((s) => s.semesterId) };
    }
    const rows = await Subject.find(query)
      .select('subjectId name credits type semesterId syllabusVersion effectiveTerm approvedBy approvedAt status -_id')
      .sort({ subjectId: 1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load approved subjects');
  }
}

/** Admin enters an approved allocation: both decision and entry are recorded. */
export async function createAllocation(req, res) {
  try {
    const { facultyId, subjectId, semesterId, section, labGroup, batch } = req.body;
    if (!facultyId || !subjectId || !semesterId) {
      return res.status(400).json({ message: 'facultyId, subjectId and semesterId are required' });
    }
    const [faculty, subject, semester] = await Promise.all([
      Faculty.findOne({ facultyId }).select('name departmentId -_id').lean(),
      Subject.findOne({ subjectId }).select('name semesterId -_id').lean(),
      Semester.findOne({ semesterId }).select('courseId -_id').lean()
    ]);
    if (!faculty || !subject || !semester) return res.status(404).json({ message: 'Faculty, subject or semester not found' });
    if (!subject.semesterId || subject.semesterId !== semesterId) {
      return res.status(409).json({ message: 'Subject does not belong to this semester/version' });
    }
    const decidedBy = text(req.body.approvedBy) || req.user.identifier;
    const { allocation } = await ensureAllocation({
      facultyId,
      facultyName: faculty.name,
      courseId: semester.courseId || faculty.departmentId || '',
      collegeId: req.user.collegeId || 'MAIN',
      semesterId,
      batch: text(batch),
      section: text(section),
      labGroup: text(labGroup),
      subjectId,
      subjectName: subject.name,
      status: 'Approved',
      startDate: req.body.startDate ? new Date(req.body.startDate) : new Date(),
      endDate: req.body.endDate ? new Date(req.body.endDate) : null,
      approvedBy: decidedBy,
      createdBy: req.user.identifier,
      remark: text(req.body.remark),
      subjectType: subject.type || ''
    }, { conflictOnDuplicate: true });
    await TeachingAllocation.updateOne(
      { _id: allocation._id },
      { $set: {
        decisionBy: decidedBy, enteredBy: req.user.identifier,
        authorityRef: text(req.body.authorityRef), approvedBy: decidedBy, approvedAt: new Date()
      } }
    );
    const doc = await TeachingAllocation.findById(allocation._id).lean();
    await syncFacultySubject(doc);
    await recordAuthority(req, {
      action: 'admin-approved-allocation', entityType: 'TeachingAllocation', entityId: String(doc._id),
      decisionBy: decidedBy, fromStatus: 'None', toStatus: 'Approved',
      comment: `Approved by ${decidedBy}, entered by ${req.user.identifier}${doc.authorityRef ? ` · ${doc.authorityRef}` : ''}`
    });
    emitSync('allocation.approved', {
      users: [doc.facultyId], roles: ['hod', 'dean', 'admin']
    }, { resourceId: doc._id, version: Date.now() });
    res.status(201).json({
      ...doc,
      approvedBy: doc.approvedBy,
      enteredBy: doc.enteredBy,
      decisionBy: doc.decisionBy,
      note: 'Approved by and Entered by are both recorded on the allocation'
    });
  } catch (error) {
    sendError(res, error, 'Could not create approved allocation');
  }
}

/** Admin saves a timetable draft; clash check runs before any write. */
export async function draftTimetable(req, res) {
  try {
    const { semesterId, day, time, startTime, endTime, roomno, courseId, subjectId, section, labGroup, batch, classType } = req.body;
    if (!semesterId || !day || !time) return res.status(400).json({ message: 'semesterId, day and time are required' });
    const slot = {
      semesterId, day: text(day).toUpperCase(), time, startTime: text(startTime), endTime: text(endTime),
      roomno: text(roomno), courseId: text(courseId), subjectId: text(subjectId),
      section: text(section), labGroup: text(labGroup), batch: text(batch), classType: classType || 'Lecture'
    };
    const [others, allocations] = await Promise.all([
      Timetable.find({ semesterId, _id: { $ne: req.params.id || null }, status: { $ne: 'Rejected' } }).lean(),
      TeachingAllocation.find({ status: 'Approved', semesterId }).lean()
    ]);
    const facultyFor = (subject) => allocations
      .filter((a) => a.subjectId === subject)
      .map((a) => a.facultyId);
    const clash = findClash(slot, others, facultyFor);
    if (clash) {
      return res.status(409).json({
        message: 'Overlapping slot: same teacher, room or section is already booked',
        clash: { day: clash.day, time: clash.time, roomno: clash.roomno, subjectId: clash.subjectId, section: clash.section }
      });
    }
    const doc = req.params.id
      ? await Timetable.findByIdAndUpdate(req.params.id, {
        $set: { ...slot, status: 'Pending', publishedAt: null, publishedBy: '', remark: text(req.body.remark) }
      }, { new: true, runValidators: true }).lean()
      : await Timetable.create({ ...slot, status: 'Pending', remark: text(req.body.remark), createdBy: req.user.identifier });
    if (!doc) return res.status(404).json({ message: 'Slot not found' });
    await recordAuthority(req, {
      action: 'timetable-draft', entityType: 'Timetable', entityId: String(doc._id),
      decisionBy: req.body.authority || req.user.identifier, toStatus: 'Pending',
      comment: 'Draft saved; awaiting HOD publish'
    });
    res.status(201).json({ ...doc.toObject(), status: doc.status, message: 'Draft saved — HOD publish will make it visible to portals' });
  } catch (error) {
    sendError(res, error, 'Could not save timetable draft');
  }
}

/** Read-only view of the existing HOD → Dean shared requests / lab bookings. */
export async function sharedOperations(req, res) {
  try {
    const [faculty, labs] = await Promise.all([
      SharedFacultyRequest.find().sort({ createdAt: -1 }).limit(100).lean(),
      LabBooking.find().sort({ createdAt: -1 }).limit(100).lean()
    ]);
    res.json({
      faculty,
      labs,
      note: 'Decisions remain with the existing HOD / Dean workflow; this is an admin view only.'
    });
  } catch (error) {
    sendError(res, error, 'Could not load shared operations');
  }
}

export async function allocationOverview(req, res) {
  try {
    const rows = await TeachingAllocation.find({ status: 'Approved' })
      .select('facultyId facultyName courseId semesterId batch section labGroup subjectId subjectName approvedBy decisionBy enteredBy authorityRef startDate endDate -_id')
      .sort({ semesterId: 1, section: 1 }).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load approved allocations');
  }
}
