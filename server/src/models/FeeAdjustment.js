import mongoose from 'mongoose';

// Approved by the Accounts Office. Scholarship / Concession / Waiver / Adjustment
// reduce what the student owes; a Refund returns money already paid.
export const ADJUSTMENT_TYPES = ['Scholarship', 'Concession', 'Waiver', 'Adjustment', 'Refund'];

const feeAdjustmentSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true, index: true },
    semesterId: { type: String, required: true, trim: true },
    type: { type: String, enum: ADJUSTMENT_TYPES, required: true },
    amount: { type: Number, required: true, min: 1 },
    reason: { type: String, required: true, trim: true },
    reference: { type: String, trim: true, default: '' }, // sanction letter / refund UTR
    status: { type: String, enum: ['Approved', 'Cancelled'], default: 'Approved' },
    approvedBy: { type: String, trim: true, default: '' },
    approvedAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

export default mongoose.model('FeeAdjustment', feeAdjustmentSchema);
