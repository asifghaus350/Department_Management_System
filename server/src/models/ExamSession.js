import mongoose from 'mongoose';

// One examination session (for example "Odd Semester 2026-27"). It owns the
// registration window, the exam fee and the admit-card release policy. Papers
// (Exam documents) and registrations point back to this sessionId.
const examSessionSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, trim: true, unique: true },
    name: { type: String, required: true, trim: true },
    academicYear: { type: String, required: true, trim: true },
    semesterId: { type: String, required: true, trim: true },
    courseId: { type: String, trim: true, default: '' },
    registrationOpen: { type: Date, default: null },
    registrationDeadline: { type: Date, default: null },
    examFee: { type: Number, min: 0, default: 0 },
    // Backlog papers a student is permitted to register for in this session.
    backlogSubjects: {
      type: [
        {
          subjectId: { type: String, trim: true },
          name: { type: String, trim: true },
          paperCode: { type: String, trim: true }
        }
      ],
      default: []
    },
    schedulePublished: { type: Boolean, default: false },
    admitReleaseDate: { type: Date, default: null },
    centre: { type: String, trim: true, default: '' },
    instructions: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Draft', 'Published'], default: 'Draft' },
    active: { type: Boolean, default: true }
  },
  { timestamps: true }
);

examSessionSchema.index({ academicYear: 1, semesterId: 1 });

export default mongoose.model('ExamSession', examSessionSchema);
