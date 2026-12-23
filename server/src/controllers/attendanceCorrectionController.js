import mongoose from 'mongoose';
import Attendance from '../models/Attendance.js';
import AttendanceCorrection from '../models/AttendanceCorrection.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import Notification from '../models/Notification.js';
import { getSettings } from '../utils/settings.js';
import { isRegisterLocked } from '../utils/attendancePolicy.js';
import { sendError } from '../utils/crud.js';

const OPEN = ['Pending'];

async function notify(recipient, audience, title, message, createdBy, collegeId = 'MAIN') {
  if (!recipient) return;
  await Notification.create({ title, message, audience, recipient, createdBy, collegeId: collegeId || 'MAIN' });
}

// POST /api/student/attendance/:id/correction { reason }
// Raised from one specific register entry. The official figure is unchanged until approved.
export async function studentRequestCorrection(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Attendance entry not found' });
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 5) return res.status(400).json({ message: 'Explain the correction in at least a few words' });

    const record = await Attendance.findOne({ _id: req.params.id, rollno: req.user.identifier }).lean();
    if (!record) return res.status(404).json({ message: 'Attendance entry not found' });

    const open = await AttendanceCorrection.findOne({
      rollno: req.user.identifier, attendanceId: record._id, status: { $in: OPEN }
    }).lean();
    if (open) {
      return res.status(409).json({ message: 'A correction request for this class is already open', correction: open });
    }

    const [faculty, student, settings] = await Promise.all([
      Faculty.findOne({ facultyId: record.facultyId }).select('name -_id').lean(),
      Student.findOne({ rollno: req.user.identifier }).select('section semesterId -_id').lean(),
      getSettings()
    ]);
    const doc = await AttendanceCorrection.create({
      facultyId: record.facultyId,
      facultyName: faculty?.name || record.facultyId,
      rollno: req.user.identifier,
      subjectId: record.subjectId,
      semesterId: record.semesterId || student?.semesterId || '',
      section: student?.section || '',
      attendanceDate: record.attendanceDate,
      attendanceId: record._id,
      oldStatus: record.status,
      newStatus: record.status === 'Present' ? 'Absent' : 'Present',
      reason,
      raisedBy: 'student',
      stage: 'Faculty',
      locked: isRegisterLocked(record.attendanceDate, settings),
      history: [{ action: 'Raised by student', reason, user: req.user.identifier }]
    });
    await notify(record.facultyId, 'faculty', 'Attendance correction request',
      `${req.user.identifier} asked to correct ${record.subjectId} on ${new Date(record.attendanceDate).toISOString().slice(0, 10)}.`,
      req.user.identifier, req.collegeId || req.user.collegeId);
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not raise correction request');
  }
}

// PUT /api/faculty/corrections/:id/verify { decision: 'Verified' | 'Rejected', remark }
// The faculty who marked the register verifies. An unlocked register is corrected
// at once; a locked one goes to the HOD.
export async function facultyVerifyCorrection(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Request not found' });
    const { decision } = req.body;
    const remark = String(req.body.remark || '').trim();
    if (!['Verified', 'Rejected'].includes(decision)) return res.status(400).json({ message: 'Invalid decision' });
    if (decision === 'Rejected' && remark.length < 3) return res.status(400).json({ message: 'Give a reason for rejecting' });

    const doc = await AttendanceCorrection.findOne({ _id: req.params.id, facultyId: req.user.identifier });
    if (!doc) return res.status(404).json({ message: 'Request not found' });
    if (doc.status !== 'Pending' || doc.stage !== 'Faculty') {
      return res.status(409).json({ message: 'This request is no longer waiting for you' });
    }

    const settings = await getSettings();
    doc.locked = isRegisterLocked(doc.attendanceDate, settings);
    doc.facultyRemark = remark;
    doc.facultyVerifiedAt = new Date();

    if (decision === 'Rejected') {
      doc.status = 'Rejected';
      doc.stage = 'Closed';
      doc.remark = remark;
      doc.reviewedBy = req.user.identifier;
      doc.reviewedAt = new Date();
      doc.history.push({ action: 'Rejected by faculty', remark, user: req.user.identifier });
    } else if (doc.locked) {
      doc.stage = 'HOD';
      doc.history.push({ action: 'Verified by faculty, sent to HOD (register locked)', remark, user: req.user.identifier });
    } else {
      const updated = await Attendance.findOneAndUpdate(
        { _id: doc.attendanceId, rollno: doc.rollno },
        { $set: { status: doc.newStatus } },
        { new: true }
      );
      if (!updated) return res.status(404).json({ message: 'The attendance entry no longer exists' });
      doc.status = 'Approved';
      doc.stage = 'Closed';
      doc.remark = remark;
      doc.reviewedBy = req.user.identifier;
      doc.reviewedAt = new Date();
      doc.history.push({ action: 'Verified and corrected by faculty', remark, user: req.user.identifier });
    }
    await doc.save();

    const outcome = doc.status === 'Pending' ? 'verified by faculty and sent to the HOD' : doc.status.toLowerCase();
    await notify(doc.rollno, 'student', 'Attendance correction update',
      `Your correction for ${doc.subjectId} on ${new Date(doc.attendanceDate).toISOString().slice(0, 10)} was ${outcome}.`,
      req.user.identifier, req.collegeId || req.user.collegeId);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update request');
  }
}
