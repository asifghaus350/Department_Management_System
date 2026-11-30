import mongoose from 'mongoose';

const passwordResetRequestSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, trim: true },
    usertype: { type: String, required: true, trim: true },
    name: { type: String, trim: true },
    reason: { type: String, trim: true },
    status: { type: String, enum: ['Pending', 'Reset', 'Rejected'], default: 'Pending' },
    reviewedBy: { type: String, trim: true },
    reviewedAt: { type: Date },
    remark: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('PasswordResetRequest', passwordResetRequestSchema);
