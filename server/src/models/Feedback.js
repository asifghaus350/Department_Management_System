import mongoose from 'mongoose';

const feedbackSchema = new mongoose.Schema(
  {
    studentRollno: { type: String, required: true, trim: true },
    studentName: { type: String, trim: true },
    facultyId: { type: String, required: true, trim: true },
    facultyName: { type: String, trim: true },
    subjectId: { type: String, trim: true },
    semesterId: { type: String, trim: true },
    teaching: { type: Number, required: true, min: 1, max: 5 },
    clarity: { type: Number, required: true, min: 1, max: 5 },
    punctuality: { type: Number, required: true, min: 1, max: 5 },
    communication: { type: Number, required: true, min: 1, max: 5 },
    comments: { type: String, trim: true }
  },
  { timestamps: true }
);

feedbackSchema.index(
  { studentRollno: 1, facultyId: 1, subjectId: 1 },
  { unique: true }
);

export default mongoose.model('Feedback', feedbackSchema);
