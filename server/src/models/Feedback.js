import mongoose from 'mongoose';

const feedbackSchema = new mongoose.Schema(
  {
    // The college the record belongs to (second audit, HA3), stamped when it
    // is created. Older records have none; they are matched through the
    // person they belong to (requestCollegeFilter), not assumed to be MAIN.
    collegeId: { type: String, trim: true, index: true },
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
