import mongoose from 'mongoose';

const semesterSchema = new mongoose.Schema(
  {
    semesterId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    courseId: { type: String, trim: true },
    kind: { type: String, enum: ['Semester', 'Session'], default: 'Semester' },
    session: { type: String, trim: true },
    section: { type: String, trim: true },
    grade: { type: String, trim: true },
    // Elective selection window, controlled by the HOD / admin.
    electiveSelectionOpen: { type: Boolean, default: false },
    electiveDeadline: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model('Semester', semesterSchema);
