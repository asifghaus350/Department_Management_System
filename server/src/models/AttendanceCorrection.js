import mongoose from 'mongoose';

const attendanceCorrectionSchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, trim: true },
    facultyName: { type: String, trim: true },
    rollno: { type: String, required: true, trim: true },
    subjectId: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    section: { type: String, trim: true },
    attendanceDate: { type: Date, required: true },
    oldStatus: { type: String, enum: ['Present', 'Absent'], required: true },
    newStatus: { type: String, enum: ['Present', 'Absent'], required: true },
    reason: { type: String, required: true, trim: true },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    remark: { type: String, trim: true },
    reviewedBy: { type: String, trim: true },
    reviewedAt: { type: Date },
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

export default mongoose.model('AttendanceCorrection', attendanceCorrectionSchema);
