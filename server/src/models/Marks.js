import mongoose from 'mongoose';

const marksSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    studentName: { type: String, trim: true },
    subjectId: { type: String, required: true, trim: true },
    subjectName: { type: String, trim: true },
    session: { type: String, trim: true },
    // Semester this mark belongs to (the exam `session` id can be different).
    semesterId: { type: String, trim: true, index: true },
    batchId: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    syllabusVersion: { type: String, trim: true, default: '' },
    examType: { type: String, default: 'Final', trim: true },
    // Internal marks split per component (internal test, assignment, viva, practical etc.)
    internal: {
      type: Map,
      of: Number,
      default: new Map()
    },
    // External (end-sem) marks directly entered by Exam Cell or imported from university
    external: {
      type: Number,
      default: null
    },
    // Final total computed from internal + external per the scheme
    totalMarks: { type: Number, default: 0 },
    maxMarks: { type: Number, default: 100 },
    percentage: { type: Number },
    grade: { type: String, trim: true },
    // Status tracking
    status: {
      type: String,
      enum: ['Entered', 'Pending External', 'Pending Internal', 'Complete', 'Published', 'Withheld', 'Absent'],
      default: 'Entered'
    },
    // For revaluation / rechecking
    revaluation: {
      requested: { type: Boolean, default: false },
      requestedAt: { type: Date, default: null },
      requestedBy: { type: String, trim: true, default: '' },
      status: { type: String, enum: ['None', 'Applied', 'In Progress', 'Revised'], default: 'None' },
      revisedAt: { type: Date, default: null }
    },
    revisedMarks: Number,
    revisedPercentage: Number,
    revisedGrade: String,
    uploadedBy: { type: String, trim: true }
  },
  { timestamps: true }
);

marksSchema.index({ rollno: 1, subjectId: 1, session: 1, examType: 1 }, { unique: true });

export default mongoose.model('Marks', marksSchema);
