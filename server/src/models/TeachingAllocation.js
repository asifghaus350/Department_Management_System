import mongoose from 'mongoose';

// HOD-controlled teaching assignment: who teaches which batch/section/subject.
const teachingAllocationSchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, trim: true },
    facultyName: { type: String, trim: true },
    courseId: { type: String, required: true, trim: true },
    schoolId: { type: String, trim: true, default: '' },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    semesterId: { type: String, required: true, trim: true },
    batch: { type: String, trim: true },
    section: { type: String, trim: true },
    subjectId: { type: String, required: true, trim: true },
    subjectName: { type: String, trim: true },
    labGroup: { type: String, trim: true },
    // Normalized identity used to prevent two effective allocations for the
    // same faculty / subject / academic scope. Built by teachingScope service.
    identityCore: { type: String, trim: true, default: '' },
    identityKey: { type: String, trim: true, default: '' },
    academicYear: { type: String, trim: true, default: '' },
    teachingComponent: { type: String, trim: true, default: 'Theory' },
    effectiveFrom: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ['Proposed', 'Pending', 'Approved', 'Rejected', 'Replaced', 'Returned', 'Expired', 'Revoked', 'Suspended'],
      default: 'Proposed'
    },
    startDate: { type: Date },
    endDate: { type: Date },
    sourceRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'SharedFacultyRequest' },
    remark: { type: String, trim: true },
    createdBy: { type: String, trim: true },
    // Decision vs. entry: HOD decisions approve, admin may enter an already
    // approved allocation on behalf of the authority.
    decisionBy: { type: String, trim: true, default: '' },
    enteredBy: { type: String, trim: true, default: '' },
    authorityRef: { type: String, trim: true, default: '' },
    approvedBy: { type: String, trim: true },
    approvedAt: { type: Date }
  },
  { timestamps: true }
);

// Only one effective (Approved) allocation may exist for an identity core.
// Rows without a normalized identity (legacy data / direct seed inserts) are
// excluded so they neither collide on '' nor block historic records. The
// migration backfills their identity before building this index; read paths
// dedupe them in the meantime. Revoked/expired/replaced rows are also excluded,
// so valid replacements and different academic periods remain possible.
teachingAllocationSchema.index(
  { collegeId: 1, identityCore: 1 },
  { unique: true, partialFilterExpression: { status: 'Approved', identityCore: { $gt: '' } } }
);
teachingAllocationSchema.index({ courseId: 1, semesterId: 1, section: 1 });
teachingAllocationSchema.index({ facultyId: 1, status: 1 });

export default mongoose.model('TeachingAllocation', teachingAllocationSchema);
