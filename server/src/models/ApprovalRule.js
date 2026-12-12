import mongoose from 'mongoose';

// College-specific approval configuration. Actions can require a designated
// role and a referenced appointment/approval; rules are effective from a date.
const approvalRuleSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    action: {
      type: String,
      required: true,
      enum: ['hodChange', 'resultPublish', 'refund', 'admitIssue', 'marksEdit']
    },
    requiredRole: { type: String, trim: true, default: 'admin' },
    requireReference: { type: Boolean, default: true },
    enabled: { type: Boolean, default: true },
    effectiveFrom: { type: Date, default: Date.now },
    note: { type: String, trim: true, default: '' },
    updatedBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

approvalRuleSchema.index({ collegeId: 1, action: 1 }, { unique: true });

export default mongoose.model('ApprovalRule', approvalRuleSchema);
