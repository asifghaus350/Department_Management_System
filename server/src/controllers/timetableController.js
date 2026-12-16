import Timetable from '../models/Timetable.js';
import FacultySubject from '../models/FacultySubject.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import Subject from '../models/Subject.js';
import Semester from '../models/Semester.js';
import Student from '../models/Student.js';
import { sendError } from '../utils/crud.js';

const DAY_ORDER = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

export async function listTimetable(req, res) {
  let studentSection = '';
  let studentLabGroup = '';
  try {
    const query = req.query.semesterId ? { semesterId: req.query.semesterId } : {};
    if (req.user.role === 'student') {
      // Students only ever see the published timetable of their own semester.
      const student = await Student.findOne({ rollno: req.user.identifier }).select('semesterId section labGroup -_id').lean();
      query.semesterId = student?.semesterId || '__none__';
      query.status = 'Approved';
      query.publishedAt = { $ne: null };
      // The raw list must obey the same section/lab-group rules as the portal.
      studentSection = student?.section || '';
      studentLabGroup = student?.labGroup || '';
    }
    if (req.user.role === 'hod') {
      const semesters = await Semester.find({ courseId: req.user.departmentId })
        .select('semesterId -_id')
        .lean();
      query.semesterId = { $in: semesters.map((s) => s.semesterId) };
    }
    let rows = await Timetable.find(query).lean();
    if (req.user.role === 'student' && (studentSection || studentLabGroup)) {
      const same = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
      rows = rows.filter((slot) => (
        (!slot.section || same(slot.section, studentSection))
        && (!slot.labGroup || same(slot.labGroup, studentLabGroup))
      ));
    }
    rows.sort(
      (a, b) =>
        DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day) || a.time.localeCompare(b.time)
    );
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch timetable');
  }
}

export async function listFacultyTimetable(req, res) {
  try {
    const [allotments, allocations] = await Promise.all([
      FacultySubject.find({ facultyId: req.user.identifier }).select('subjectId -_id').lean(),
      TeachingAllocation.find({ facultyId: req.user.identifier, status: 'Approved' }).select('subjectId -_id').lean()
    ]);
    // HOD-approved allocations and plain allotments both resolve to the same
    // published Timetable records that students see.
    const subjectIds = [...new Set([...allotments, ...allocations].map((a) => a.subjectId))];
    const rows = await Timetable.find({
      subjectId: { $in: subjectIds },
      status: 'Approved',
      publishedAt: { $ne: null }
    }).lean();
    const subjects = await Subject.find({ subjectId: { $in: subjectIds } })
      .select('subjectId name -_id')
      .lean();
    const sMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
    rows.sort(
      (a, b) =>
        DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day) || a.time.localeCompare(b.time)
    );
    res.json(rows.map((r) => ({ ...r, subjectName: sMap[r.subjectId] || r.subjectId })));
  } catch (error) {
    sendError(res, error, 'Could not fetch faculty timetable');
  }
}

export async function createSlot(req, res) {
  try {
    const {
      semesterId, roomno, day, time, courseId, subjectId,
      startTime, endTime, batch, section, labGroup, classType, status
    } = req.body;
    if (!semesterId || !day || !time) {
      return res.status(400).json({ message: 'semesterId, day and time are required' });
    }
    const effectiveStatus = (status || '').trim().toLowerCase() || 'Draft';
    const doc = await Timetable.create({
      semesterId,
      roomno,
      day: day.toUpperCase(),
      time,
      courseId,
      subjectId,
      startTime,
      endTime,
      batch,
      section,
      labGroup,
      classType,
      status: effectiveStatus,
      // An admin-created slot starts as a draft; it becomes approved (and goes live)
      // only when the HOD explicitly publishes it.
      ...(effectiveStatus === 'Approved'
        ? { publishedAt: new Date(), publishedBy: req.user.identifier, approvedBy: req.user.identifier, approvedAt: new Date() }
        : {})
    });
    res.status(201).json(doc);
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Invalid day value' });
    }
    sendError(res, error, 'Could not add timetable slot');
  }
}

export async function removeSlot(req, res) {
  try {
    const doc = await Timetable.findByIdAndDelete(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Slot not found' });
    res.json({ message: 'Slot deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete slot');
  }
}
