import mongoose from 'mongoose';

const attendanceSchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, trim: true },
    rollno: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    section: { type: String, trim: true, default: '' },
    subjectId: { type: String, required: true, trim: true },
    attendanceDate: { type: Date, required: true },
    status: { type: String, enum: ['Present', 'Absent'], required: true },
    batchId: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    syllabusVersion: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

attendanceSchema.index(
  { facultyId: 1, rollno: 1, subjectId: 1, attendanceDate: 1 },
  { unique: true }
);

export default mongoose.model('Attendance', attendanceSchema);
