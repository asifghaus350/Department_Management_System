import mongoose from 'mongoose';

// A correction raised by the student from the admit card itself.
const admitCardCorrectionSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    name: { type: String, trim: true, default: '' },
    sessionId: { type: String, required: true, trim: true },
    cardId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdmitCard', default: null },
    reference: { type: String, required: true, trim: true, unique: true },
    field: {
      type: String,
      enum: ['Name', 'Photo', 'Roll number', 'Enrolment number', 'Programme', 'Semester', 'Papers', 'Centre'],
      required: true
    },
    currentValue: { type: String, trim: true, default: '' },
    requestedValue: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },
    document: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null },
    remark: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

admitCardCorrectionSchema.index({ rollno: 1, sessionId: 1 });
// One open request at a time, enforced by the database too (B15): two
// simultaneous submissions cannot both pass the check-then-create.
admitCardCorrectionSchema.index({ rollno: 1, sessionId: 1, field: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' }, name: 'one_pending_admit_correction_per_field' });

export default mongoose.model('AdmitCardCorrection', admitCardCorrectionSchema);
