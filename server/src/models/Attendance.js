import mongoose from 'mongoose';

const attendanceSchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, trim: true },
    rollno: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    section: { type: String, trim: true, default: '' },
    subjectId: { type: String, required: true, trim: true },
    attendanceDate: { type: Date, required: true },
    // Late/Excused are accepted only when the institution enables them
    // (Setting.attendanceLateEnabled / attendanceExcusedEnabled).
    status: { type: String, enum: ['Present', 'Absent', 'Late', 'Excused'], required: true },
    // Faculty-only remark; never returned to student portal views.
    remark: { type: String, trim: true, maxlength: 300, default: '' },
    batchId: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    syllabusVersion: { type: String, trim: true, default: '' },
    // Occurrence identity links an attendance register to one resolved session
    // (including rescheduled/substitute/makeup occurrences).
    slotId: { type: String, trim: true, default: '' },
    occurrenceKey: { type: String, trim: true, default: '' },
    originalOccurrenceKey: { type: String, trim: true, default: '' },
    changeId: { type: String, trim: true, default: '' },
    occurrenceType: { type: String, trim: true, default: '' },
    // Step 04.7 — lifecycle and provenance for audit-grade registers.
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'AttendanceSession', default: null },
    room: { type: String, trim: true, default: '' },
    classDurationMinutes: { type: Number, min: 0, default: 0 },
    timezone: { type: String, trim: true, default: '' },
    academicDateKey: { type: String, trim: true, default: '' },
    locked: { type: Boolean, default: false },
    markedBy: { type: String, trim: true, default: '' },
    markedAt: { type: Date, default: null },
    version: { type: Number, default: 0 },
    source: { type: String, enum: ['portal', 'api', 'correction', 'import', 'migration'], default: 'portal' }
  },
  { timestamps: true }
);

attendanceSchema.index(
  { facultyId: 1, rollno: 1, subjectId: 1, attendanceDate: 1 },
  { unique: true }
);
attendanceSchema.index({ rollno: 1, subjectId: 1, attendanceDate: -1 });
attendanceSchema.index({ occurrenceKey: 1, rollno: 1 });
attendanceSchema.index(
  { occurrenceKey: 1, rollno: 1, subjectId: 1 },
  { unique: true, partialFilterExpression: { occurrenceKey: { $type: 'string', $gt: '' } } }
);
attendanceSchema.index({ changeId: 1 });
attendanceSchema.index({ collegeId: 1, attendanceDate: -1 });

export default mongoose.model('Attendance', attendanceSchema);
