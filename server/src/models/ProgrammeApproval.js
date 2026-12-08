import mongoose from 'mongoose';

// An approved programme + syllabus version, with the term from which it is
// effective. Old batches point to their own approval, so their marksheets and
// attendance keep resolving against the syllabus that was in force back then.
const programmeApprovalSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    schoolId: { type: String, trim: true, default: '' },
    departmentId: { type: String, trim: true, default: '' },
    code: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    degreeType: { type: String, trim: true, default: 'B.Tech' },
    syllabusVersion: { type: String, required: true, trim: true },
    effectiveTerm: { type: String, required: true, trim: true },
    status: { type: String, enum: ['Approved', 'Archived'], default: 'Approved' },
    approvedBy: { type: String, trim: true, default: '' },
    approvedAt: { type: Date, default: Date.now },
    createdBy: { type: String, trim: true, default: '' },
    previousVersionId: { type: String, trim: true, default: '' },
    archivedBy: { type: String, trim: true, default: '' },
    archivedAt: { type: Date, default: null },
    note: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

programmeApprovalSchema.index(
  { collegeId: 1, departmentId: 1, code: 1, syllabusVersion: 1 },
  { unique: true }
);

export default mongoose.model('ProgrammeApproval', programmeApprovalSchema);
