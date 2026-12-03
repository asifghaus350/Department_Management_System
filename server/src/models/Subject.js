import mongoose from 'mongoose';

export const SUBJECT_TYPES = ['Theory', 'Lab', 'Elective', 'Project'];

const subjectSchema = new mongoose.Schema(
  {
    subjectId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    semesterId: { type: String, trim: true },
    credits: { type: Number, min: 0, max: 30, default: 0 },
    type: { type: String, enum: SUBJECT_TYPES, default: 'Theory' },
    syllabusUrl: { type: String, trim: true, default: '' },
    // Electives offered together (student picks one per group). Empty = "Elective".
    electiveGroup: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

export default mongoose.model('Subject', subjectSchema);
