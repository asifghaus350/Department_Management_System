import mongoose from 'mongoose';

export const PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'DD', 'Bank transfer', 'Cheque', 'Online'];

// One payment attempt or receipt.
//  Initiated - online order created, nothing paid yet
//  Pending   - money may have been debited / offline payment reported; awaiting verification
//  Success   - verified by the gateway or the Accounts Office (only these count as paid)
//  Failed    - declined, rejected or not verified
const feePaymentSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true, index: true },
    semesterId: { type: String, required: true, trim: true },
    courseId: { type: String, trim: true },
    amount: { type: Number, required: true, min: 1 },
    mode: { type: String, enum: PAYMENT_MODES, required: true },
    source: { type: String, enum: ['online', 'offline'], default: 'offline' },
    attemptRef: { type: String, trim: true, unique: true, sparse: true }, // shown to the student
    reference: { type: String, trim: true, default: '' }, // UTR / DD no. / gateway payment id
    receiptNo: { type: String, unique: true, sparse: true },
    status: { type: String, enum: ['Initiated', 'Pending', 'Success', 'Failed'], default: 'Success' },
    failureReason: { type: String, trim: true, default: '' },
    paidAt: { type: Date, default: Date.now },
    recordedBy: { type: String, trim: true, default: '' }, // admin id, 'online' or the student
    verifiedBy: { type: String, trim: true, default: '' },
    verifiedAt: { type: Date, default: null },
    note: { type: String, trim: true, default: '' },
    razorpayOrderId: { type: String, trim: true, index: true },
    razorpayPaymentId: { type: String, trim: true }
  },
  { timestamps: true }
);

// One gateway payment can confirm only one attempt.
feePaymentSchema.index({ razorpayPaymentId: 1 }, { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } });

export default mongoose.model('FeePayment', feePaymentSchema);
