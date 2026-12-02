import mongoose from 'mongoose';

const resultApprovalSchema = new mongoose.Schema(
  {
    schoolId: { type: String, required: true, trim: true },
    departmentId: { type: String, required: true, trim: true },
    semesterId: { type: String, required: true, trim: true },
    version: { type: Number, default: 1 },
    status: { type: String, enum: ['Pending', 'Approved', 'Returned'], default: 'Pending' },
    submittedBy: { type: String, trim: true },
    reviewedBy: { type: String, trim: true },
    reason: { type: String, trim: true },
    reviewedAt: { type: Date }
  },
  { timestamps: true }
);

resultApprovalSchema.index({ schoolId: 1, status: 1 });

export default mongoose.model('ResultApproval', resultApprovalSchema);
