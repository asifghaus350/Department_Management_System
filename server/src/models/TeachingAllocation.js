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

teachingAllocationSchema.index({ courseId: 1, semesterId: 1, section: 1 });
teachingAllocationSchema.index({ facultyId: 1, status: 1 });

export default mongoose.model('TeachingAllocation', teachingAllocationSchema);
