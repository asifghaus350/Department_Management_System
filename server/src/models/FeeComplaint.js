import mongoose from 'mongoose';

export const COMPLAINT_TYPES = ['Payment deducted but not reflected', 'Incorrect fee amount'];

const feeComplaintSchema = new mongoose.Schema(
  {
    // The college the record belongs to (second audit, HA3), stamped when it
    // is created. Older records have none; they are matched through the
    // person they belong to (requestCollegeFilter), not assumed to be MAIN.
    collegeId: { type: String, trim: true, index: true },
    reference: { type: String, trim: true, unique: true },
    rollno: { type: String, required: true, trim: true, index: true },
    semesterId: { type: String, trim: true },
    paymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeePayment', default: null },
    transactionRef: { type: String, trim: true, default: '' },
    type: { type: String, enum: COMPLAINT_TYPES, required: true },
    description: { type: String, required: true, trim: true },
    status: { type: String, enum: ['Open', 'In review', 'Resolved', 'Rejected'], default: 'Open' },
    queue: { type: String, enum: ['Accounts', 'Examination', 'Technical', 'Unassigned'], default: 'Unassigned' },
    verificationStatus: { type: String, enum: ['Not checked', 'In verification', 'Verified', 'Rejected'], default: 'Not checked' },
    routedBy: { type: String, trim: true, default: '' },
    response: { type: String, trim: true, default: '' },
    handledBy: { type: String, trim: true, default: '' },
    handledAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model('FeeComplaint', feeComplaintSchema);
