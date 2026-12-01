import mongoose from 'mongoose';

const attendanceReminderSchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, trim: true },
    facultyName: { type: String, trim: true },
    subjectId: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    section: { type: String, trim: true },
    date: { type: Date, required: true },
    message: { type: String, trim: true },
    sentBy: { type: String, trim: true }
  },
  { timestamps: true }
);

attendanceReminderSchema.index({ facultyId: 1, createdAt: -1 });

export default mongoose.model('AttendanceReminder', attendanceReminderSchema);
