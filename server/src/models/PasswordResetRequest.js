import mongoose from 'mongoose';

const passwordResetRequestSchema = new mongoose.Schema(
  {
    // College of the account the request names (B1), stamped when the request
    // is filed. Older requests have none; the reset itself is still limited
    // to an account of the admin's own college.
    collegeId: { type: String, trim: true, index: true },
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
