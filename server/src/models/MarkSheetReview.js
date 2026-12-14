import mongoose from 'mongoose';

const markSheetReviewSchema = new mongoose.Schema(
  {
    subjectId: { type: String, required: true, trim: true },
    semesterId: { type: String, required: true, trim: true },
    facultyId: { type: String, trim: true },
    allocationId: { type: String, trim: true, default: '' },
    section: { type: String, trim: true, default: '' },
    labGroup: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true, default: '' },
    action: { type: String, enum: ['Verified', 'Returned'], required: true },
    comment: { type: String, trim: true },
    reviewedBy: { type: String, trim: true },
    snapshot: { type: mongoose.Schema.Types.Mixed }
  },
  { timestamps: true }
);

markSheetReviewSchema.index({ subjectId: 1, createdAt: -1 });

export default mongoose.model('MarkSheetReview', markSheetReviewSchema);
