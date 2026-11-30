import mongoose from 'mongoose';

const certificateRequestSchema = new mongoose.Schema(
  {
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
      enum: ['Pending', 'Approved', 'Rejected', 'Issued'],
      default: 'Pending'
    },
    remark: { type: String, trim: true },
    reviewedBy: { type: String, trim: true },
    reviewedAt: { type: Date },
    issuedAt: { type: Date }
  },
  { timestamps: true }
);

certificateRequestSchema.index({ rollno: 1, createdAt: -1 });

export default mongoose.model('CertificateRequest', certificateRequestSchema);
