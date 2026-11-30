import mongoose from 'mongoose';

const marksSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    studentName: { type: String, trim: true },
    subjectId: { type: String, required: true, trim: true },
    subjectName: { type: String, trim: true },
    session: { type: String, trim: true },
    examType: { type: String, default: 'Final', trim: true },
    marksObtained: { type: Number, required: true },
    maxMarks: { type: Number, default: 100 },
    percentage: { type: Number },
    grade: { type: String, trim: true },
    uploadedBy: { type: String, trim: true }
  },
  { timestamps: true }
);

marksSchema.index({ rollno: 1, subjectId: 1, session: 1, examType: 1 }, { unique: true });

export default mongoose.model('Marks', marksSchema);
