import mongoose from 'mongoose';

// One scheduled class session whose register may be pending, submitted or cancelled.
const attendanceSessionSchema = new mongoose.Schema(
  {
    subjectId: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    section: { type: String, trim: true },
    labGroup: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true },
    facultyId: { type: String, trim: true },
    attendanceDate: { type: Date, required: true },
    status: {
      type: String,
      enum: ['Scheduled', 'Submitted', 'Cancelled'],
      default: 'Scheduled'
    },
    scheduledBy: { type: String, trim: true },
    cancelledBy: { type: String, trim: true },
    remark: { type: String, trim: true },
    slotId: { type: String, trim: true, default: '' },
    occurrenceKey: { type: String, trim: true, default: '' },
    changeId: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

attendanceSessionSchema.index(
  { subjectId: 1, attendanceDate: 1, section: 1, labGroup: 1 },
  { unique: true }
);

export default mongoose.model('AttendanceSession', attendanceSessionSchema);
