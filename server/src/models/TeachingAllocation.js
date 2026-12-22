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
    // Admission/session cohort label (e.g. 2025-29). Distinct from academicYear
    // (the running teaching year) so both remain available to the portals.
    academicSession: { type: String, trim: true, default: '' },
    teachingComponent: { type: String, trim: true, default: 'Theory' },
    effectiveFrom: { type: String, trim: true, default: '' },
    // Human-readable allocation reference used in audit, notices and portals.
    allocationReference: { type: String, trim: true },
    // Allocated (not delivered) weekly workload. Kept separate from timetable
    // slots so scheduled and unscheduled requirements can be compared.
    lectureHours: { type: Number, default: 0, min: 0 },
    practicalHours: { type: Number, default: 0, min: 0 },
    tutorialHours: { type: Number, default: 0, min: 0 },
    weeklyHours: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ['Proposed', 'Pending', 'Approved', 'Rejected', 'Replaced', 'Returned', 'Expired', 'Revoked', 'Suspended'],
      default: 'Proposed'
    },
    // Lifecycle provenance. Rejection and revocation keep their own reason and
    // actor so the history survives any later correction or replacement.
    rejectedBy: { type: String, trim: true, default: '' },
    rejectedAt: { type: Date },
    rejectionReason: { type: String, trim: true, default: '' },
    revokedBy: { type: String, trim: true, default: '' },
    revokedAt: { type: Date },
    revocationReason: { type: String, trim: true, default: '' },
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
    approvedAt: { type: Date },
    // Step 04.5 — real employee identity and acting authority provenance.
    createdByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    approvedByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    actingAssignmentId: { type: String, trim: true, default: '' },
    actingAssignmentRef: { type: String, trim: true, default: '' }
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
// Sparse: legacy rows written before references existed are left untouched.
teachingAllocationSchema.index({ allocationReference: 1 }, { unique: true, sparse: true });

export default mongoose.model('TeachingAllocation', teachingAllocationSchema);
