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
    // Approved catalogue identity: code, credits and syllabus version are
    // immutable for a version; a revision is a new subject id.
    subjectCode: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    batchId: { type: String, trim: true, default: '' },
    syllabusVersion: { type: String, trim: true, default: '' },
    effectiveTerm: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
    approvedBy: { type: String, trim: true, default: '' },
    approvedAt: { type: Date, default: null },
    createdBy: { type: String, trim: true, default: '' },
    previousVersionId: { type: String, trim: true, default: '' },
    archivedBy: { type: String, trim: true, default: '' },
    archivedAt: { type: Date, default: null },
    // Electives offered together (student picks one per group). Empty = "Elective".
    electiveGroup: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

export default mongoose.model('Subject', subjectSchema);
