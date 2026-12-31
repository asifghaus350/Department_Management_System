import mongoose from 'mongoose';

const certificateRequestSchema = new mongoose.Schema(
  {
    // Owning college (the student's). Requests saved before this field existed
    // have none and count as MAIN (collegeIdQuery matches '', null, missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    rollno: { type: String, required: true, trim: true },
    studentName: { type: String, trim: true },
    courseId: { type: String, trim: true },
    semesterId: { type: String, trim: true },
    type: {
      type: String,
      required: true,
      enum: ['Bonafide', 'Transfer Certificate', 'Migration Certificate', 'Character Certificate'],
      default: 'Bonafide'
    },
    purpose: { type: String, trim: true },
    status: {
      type: String,
      enum: ['Pending', 'Approved', 'Rejected', 'Issued', 'Withdrawn'],
      default: 'Pending'
    },
    withdrawnAt: { type: Date, default: null },
    remark: { type: String, trim: true },
    reviewedBy: { type: String, trim: true },
    reviewedAt: { type: Date },
    issuedAt: { type: Date }
  },
  { timestamps: true }
);

certificateRequestSchema.index({ rollno: 1, createdAt: -1 });
// One open request at a time, enforced by the database too (B15): two
// simultaneous submissions cannot both pass the check-then-create.
certificateRequestSchema.index({ rollno: 1, type: 1 }, { unique: true, partialFilterExpression: { status: 'Pending' }, name: 'one_pending_certificate_per_type' });

export default mongoose.model('CertificateRequest', certificateRequestSchema);
