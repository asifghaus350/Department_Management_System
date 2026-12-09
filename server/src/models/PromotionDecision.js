import mongoose from 'mongoose';

// A designated authority approves academic promotion; the college admin then
// applies that decision to the enrolment record with its effective date.
const promotionDecisionSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    fromSemesterId: { type: String, required: true, trim: true },
    toSemesterId: { type: String, required: true, trim: true },
    batchId: { type: String, trim: true, default: '' },
    section: { type: String, trim: true, default: '' },
    effectiveDate: { type: Date, required: true },
    decision: { type: String, enum: ['Approved', 'Rejected'], default: 'Approved' },
    authorityRef: { type: String, trim: true, default: '' },
    decidedBy: { type: String, trim: true, default: '' },
    note: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Pending', 'Applied', 'Cancelled'], default: 'Pending' },
    appliedCount: { type: Number, default: 0 },
    appliedBy: { type: String, trim: true, default: '' },
    appliedAt: { type: Date, default: null },
    createdBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

promotionDecisionSchema.index({ collegeId: 1, status: 1 });

export default mongoose.model('PromotionDecision', promotionDecisionSchema);
