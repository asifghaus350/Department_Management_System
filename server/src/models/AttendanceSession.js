import mongoose from 'mongoose';

// One scheduled class session whose register may be draft, submitted,
// finalized, locked, reopened or cancelled. Step 04.7 extends the legacy
// Scheduled/Submitted/Cancelled lifecycle without breaking legacy rows.
const attendanceSessionSchema = new mongoose.Schema(
  {
    subjectId: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    courseId: { type: String, trim: true, default: '' },
    section: { type: String, trim: true },
    labGroup: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true },
    facultyId: { type: String, trim: true },
    attendanceDate: { type: Date, required: true },
    status: {
      type: String,
      // Open: an authorized faculty opened the register (nothing saved yet).
      enum: ['Scheduled', 'Open', 'Draft', 'Submitted', 'Finalized', 'Locked', 'Reopened', 'Cancelled'],
      default: 'Scheduled'
    },
    scheduledBy: { type: String, trim: true },
    cancelledBy: { type: String, trim: true },
    remark: { type: String, trim: true },
    slotId: { type: String, trim: true, default: '' },
    occurrenceKey: { type: String, trim: true, default: '' },
    originalOccurrenceKey: { type: String, trim: true, default: '' },
    changeId: { type: String, trim: true, default: '' },
    occurrenceType: { type: String, trim: true, default: '' },
    temporalStatus: { type: String, trim: true, default: '' },
    room: { type: String, trim: true, default: '' },
    timezone: { type: String, trim: true, default: '' },
    academicDateKey: { type: String, trim: true, default: '' },
    durationMinutes: { type: Number, min: 0, default: 0 },
    // Draft register rows live here until submitted so official attendance
    // averages never include unsubmitted work.
    draftRecords: {
      type: [{
        _id: false, rollno: String,
        status: { type: String, enum: ['Present', 'Absent', 'Late', 'Excused', ''] },
        remark: { type: String, trim: true, default: '' },
        at: Date
      }],
      default: []
    },
    submittedBy: { type: String, trim: true, default: '' },
    submittedAt: { type: Date, default: null },
    finalizedBy: { type: String, trim: true, default: '' },
    finalizedAt: { type: Date, default: null },
    lockedBy: { type: String, trim: true, default: '' },
    lockedAt: { type: Date, default: null },
    reopenedBy: { type: String, trim: true, default: '' },
    reopenedAt: { type: Date, default: null },
    reopenReason: { type: String, trim: true, default: '' },
    deliveryConfirmed: { type: Boolean, default: false },
    deliveredAt: { type: Date, default: null },
    // Explicit class-delivery confirmation (topic, actual duration, remarks).
    // deliveredMinutes stays 0 until confirmed - it is never fabricated.
    topicCovered: { type: String, trim: true, maxlength: 500, default: '' },
    deliveredMinutes: { type: Number, min: 0, max: 600, default: 0 },
    teachingRemarks: { type: String, trim: true, maxlength: 500, default: '' },
    deliveryConfirmedBy: { type: String, trim: true, default: '' },
    deliveryConfirmedAt: { type: Date, default: null },
    actualStartTime: { type: String, trim: true, default: '' },
    actualEndTime: { type: String, trim: true, default: '' },
    openedBy: { type: String, trim: true, default: '' },
    openedAt: { type: Date, default: null },
    scheduledFacultyId: { type: String, trim: true, default: '' },
    // Correction state is tracked separately from the register lifecycle.
    pendingCorrections: { type: Number, min: 0, default: 0 },
    corrected: { type: Boolean, default: false },
    correctedAt: { type: Date, default: null },
    lockReason: { type: String, trim: true, default: '' },
    lockPeriod: { type: String, trim: true, default: '' },
    studentCount: { type: Number, min: 0, default: 0 },
    presentCount: { type: Number, min: 0, default: 0 },
    absentCount: { type: Number, min: 0, default: 0 },
    lateCount: { type: Number, min: 0, default: 0 },
    excusedCount: { type: Number, min: 0, default: 0 },
    version: { type: Number, min: 0, default: 0 },
    idempotencyKey: { type: String, trim: true, default: '' },
    lastSavedBy: { type: String, trim: true, default: '' },
    lastSavedAt: { type: Date, default: null },
    lastActionBy: { type: String, trim: true, default: '' },
    lastActionAt: { type: Date, default: null },
    lifecycleHistory: {
      type: [{
        _id: false,
        action: { type: String, trim: true },
        fromStatus: { type: String, trim: true, default: '' },
        toStatus: { type: String, trim: true, default: '' },
        reason: { type: String, trim: true, default: '' },
        user: { type: String, trim: true, default: '' },
        actingRole: { type: String, trim: true, default: '' },
        at: { type: Date, default: Date.now }
      }],
      default: []
    }
  },
  { timestamps: true }
);

attendanceSessionSchema.index(
  { subjectId: 1, attendanceDate: 1, section: 1, labGroup: 1, occurrenceKey: 1 },
  { unique: true }
);
attendanceSessionSchema.index({ facultyId: 1, attendanceDate: -1 });
attendanceSessionSchema.index({ occurrenceKey: 1 });
attendanceSessionSchema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string', $gt: '' } } }
);

export default mongoose.model('AttendanceSession', attendanceSessionSchema);
