import mongoose from 'mongoose';

// Which fee settings an authorised Accounts user may change. College Admin
// grants the access and defines the permitted keys; the service role decides.
const feeAuthoritySchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    identifier: { type: String, required: true, trim: true },
    permittedSettings: {
      type: [String],
      default: ['lateFinePerDay', 'maxLateFine', 'feePaymentInfo']
    },
    allowedActions: {
      type: [String],
      default: ['verifyPayment', 'concession', 'refund', 'manualPayment', 'complaintRouting']
    },
    appointmentRef: { type: String, trim: true, default: '' },
    grantedBy: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Active', 'Revoked'], default: 'Active' },
    createdBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

feeAuthoritySchema.index({ collegeId: 1, identifier: 1 }, { unique: true });

export default mongoose.model('FeeAuthority', feeAuthoritySchema);
