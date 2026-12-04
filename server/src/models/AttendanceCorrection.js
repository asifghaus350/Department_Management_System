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
    attendanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Attendance' },
    raisedBy: { type: String, enum: ['faculty', 'student'], default: 'faculty' },
    // student requests: Faculty verifies first; locked registers then go to the HOD.
    stage: { type: String, enum: ['Faculty', 'HOD', 'Closed'], default: 'HOD' },
    locked: { type: Boolean, default: false },
    facultyRemark: { type: String, trim: true, default: '' },
    facultyVerifiedAt: { type: Date, default: null },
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
attendanceCorrectionSchema.index({ rollno: 1, attendanceId: 1 });

export default mongoose.model('AttendanceCorrection', attendanceCorrectionSchema);
