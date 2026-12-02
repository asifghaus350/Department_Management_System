import mongoose from 'mongoose';

// HOD-controlled teaching assignment: who teaches which batch/section/subject.
const teachingAllocationSchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, trim: true },
    facultyName: { type: String, trim: true },
    courseId: { type: String, required: true, trim: true },
    semesterId: { type: String, required: true, trim: true },
    batch: { type: String, trim: true },
    section: { type: String, trim: true },
    subjectId: { type: String, required: true, trim: true },
    subjectName: { type: String, trim: true },
    labGroup: { type: String, trim: true },
    status: {
      type: String,
      enum: ['Proposed', 'Approved', 'Rejected', 'Replaced', 'Returned'],
      default: 'Proposed'
    },
    startDate: { type: Date },
    endDate: { type: Date },
    sourceRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'SharedFacultyRequest' },
    remark: { type: String, trim: true },
    createdBy: { type: String, trim: true },
    approvedBy: { type: String, trim: true },
    approvedAt: { type: Date }
  },
  { timestamps: true }
);

teachingAllocationSchema.index({ courseId: 1, semesterId: 1, section: 1 });
teachingAllocationSchema.index({ facultyId: 1, status: 1 });

export default mongoose.model('TeachingAllocation', teachingAllocationSchema);
