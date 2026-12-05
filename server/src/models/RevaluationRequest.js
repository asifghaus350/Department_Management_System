import mongoose from 'mongoose';

// A revaluation/rechecking request submitted by a student for a specific subject.
// The Exam Cell reviews and either approves (revised marks) or rejects.
const revaluationRequestSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    subjectId: { type: String, required: true, trim: true },
    sessionId: { type: String, required: true, trim: true },
    reason: { type: String, required: true, trim: true },
    // Which component(s) the student wants rechecked (optional — blank means whole paper)
    components: {
      type: [String],
      enum: ['internal', 'external', 'full'],
      default: ['full']
    },
    status: {
      type: String,
      enum: ['Pending', 'Under Review', 'Approved', 'Rejected'],
      default: 'Pending'
    },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null },
    remark: { type: String, trim: true, default: '' },
    // If approved, the revised marks that replace the original
    revisedMarks: { type: Number, default: null },
    revisedPercentage: { type: Number, default: null },
    revisedGrade: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

revaluationRequestSchema.index({ rollno: 1, subjectId: 1, sessionId: 1 });
revaluationRequestSchema.index({ status: 1 });

export default mongoose.model('RevaluationRequest', revaluationRequestSchema);