import mongoose from 'mongoose';

// One immutable published version per semester. Result screen, PDF and reports
// all read from the same snapshot.
const resultPublicationSchema = new mongoose.Schema(
  {
    semesterId: { type: String, required: true, unique: true, trim: true },
    version: { type: Number, default: 1 },
    scope: { type: String, enum: ['internal', 'final'], default: 'internal' },
    publishedBy: { type: String, trim: true },
    publishedAt: { type: Date, default: Date.now },
    rows: [{ _id: false, rollno: String, name: String, subjectId: String, subjectName: String, marks: Number, max: Number, percentage: Number, grade: String, passed: Boolean, absent: Boolean }],
    reason: { type: String, trim: true },
    previousVersion: { type: Number }
  },
  { timestamps: true }
);

export default mongoose.model('ResultPublication', resultPublicationSchema);
