import mongoose from 'mongoose';

// Technical complaint for an admit card / result download. A reference number
// is always stored so the student can quote it while the Exam Cell works on it.
const documentComplaintSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true, trim: true },
    rollno: { type: String, required: true, trim: true },
    // Owning college (the student's). Older rows without it count as MAIN.
    collegeId: { type: String, trim: true, default: 'MAIN' },
    kind: { type: String, enum: ['admitCard', 'result'], required: true },
    sessionId: { type: String, trim: true, default: '' },
    semesterId: { type: String, trim: true, default: '' },
    description: { type: String, required: true, trim: true },
    status: { type: String, enum: ['Open', 'In review', 'Resolved', 'Rejected'], default: 'Open' },
    verificationStatus: { type: String, enum: ['Not checked', 'In verification', 'Verified', 'Rejected'], default: 'Not checked' },
    response: { type: String, trim: true, default: '' },
    handledBy: { type: String, trim: true, default: '' },
    handledAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model('DocumentComplaint', documentComplaintSchema);
