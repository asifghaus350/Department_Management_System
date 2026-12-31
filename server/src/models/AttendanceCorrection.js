import mongoose from 'mongoose';

const attendanceCorrectionSchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, trim: true },
    facultyName: { type: String, trim: true },
    rollno: { type: String, required: true, trim: true },
    subjectId: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    section: { type: String, trim: true },
    attendanceDate: { type: Date, required: true },
    oldStatus: { type: String, enum: ['Present', 'Absent', 'Late', 'Excused'], required: true },
    newStatus: { type: String, enum: ['Present', 'Absent', 'Late', 'Excused'], required: true },
    evidence: { type: String, trim: true, maxlength: 500, default: '' },
    reason: { type: String, required: true, trim: true },
    attendanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Attendance' },
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AttendanceSession', default: null },
    occurrenceKey: { type: String, trim: true, default: '' },
    raisedBy: { type: String, enum: ['faculty', 'student'], default: 'faculty' },
    correctionType: { type: String, enum: ['student', 'faculty', 'lifecycle', 'roster'], default: 'student' },
    // student requests: Faculty verifies first; locked registers then go to the HOD.
    stage: { type: String, enum: ['Faculty', 'HOD', 'Admin', 'Closed'], default: 'HOD' },
    locked: { type: Boolean, default: false },
    facultyRemark: { type: String, trim: true, default: '' },
    facultyVerifiedAt: { type: Date, default: null },
    // Returned: sent back to the requester for more information; it stays an
    // active request (blocks duplicates) until resubmitted or withdrawn.
    status: { type: String, enum: ['Pending', 'Returned', 'Approved', 'Rejected', 'Withdrawn'], default: 'Pending' },
    returnedBy: { type: String, trim: true, default: '' },
    returnedAt: { type: Date, default: null },
    returnReason: { type: String, trim: true, default: '' },
    appliedAt: { type: Date, default: null },
    appliedValues: {
      type: { _id: false, previousStatus: String, updatedStatus: String, attendanceVersion: Number },
      default: null
    },
    remark: { type: String, trim: true },
    reviewedBy: { type: String, trim: true },
    reviewedAt: { type: Date },
    requestedBy: { type: String, trim: true, default: '' },
    escalatedBy: { type: String, trim: true, default: '' },
    escalatedAt: { type: Date, default: null },
    resolution: { type: String, trim: true, default: '' },
    version: { type: Number, min: 0, default: 0 },
    idempotencyKey: { type: String, trim: true, default: '' },
    history: [
      {
        _id: false,
        action: { type: String, trim: true },
        reason: { type: String, trim: true },
        user: { type: String, trim: true },
        remark: { type: String, trim: true },
        at: { type: Date, default: Date.now }
      }
    ]
  },
  { timestamps: true }
);

attendanceCorrectionSchema.index({ status: 1, facultyId: 1 });
attendanceCorrectionSchema.index({ rollno: 1, attendanceId: 1 });
// One open request at a time, enforced by the database too (B15): two
// simultaneous submissions cannot both pass the check-then-create.
attendanceCorrectionSchema.index({ rollno: 1, attendanceId: 1 }, { unique: true, partialFilterExpression: { status: 'Pending', rollno: { $type: 'string' }, attendanceId: { $exists: true } }, name: 'one_pending_correction_per_class' });
attendanceCorrectionSchema.index({ status: 1, stage: 1, collegeId: 1 });
attendanceCorrectionSchema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string', $gt: '' } } }
);

export default mongoose.model('AttendanceCorrection', attendanceCorrectionSchema);
