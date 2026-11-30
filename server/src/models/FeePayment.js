import mongoose from 'mongoose';

export const PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'DD', 'Bank transfer', 'Cheque', 'Online'];

const feePaymentSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true, index: true },
    semesterId: { type: String, required: true, trim: true },
    courseId: { type: String, trim: true },
    amount: { type: Number, required: true, min: 1 },
    mode: { type: String, enum: PAYMENT_MODES, required: true },
    reference: { type: String, trim: true, default: '' }, // UTR / DD no. / txn id
    receiptNo: { type: String, unique: true, sparse: true },
    status: { type: String, enum: ['Pending', 'Success', 'Failed'], default: 'Success' },
    paidAt: { type: Date, default: Date.now },
    recordedBy: { type: String, trim: true, default: '' }, // admin id, or 'online'
    note: { type: String, trim: true, default: '' },
    razorpayOrderId: { type: String, trim: true, index: true },
    razorpayPaymentId: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('FeePayment', feePaymentSchema);
