import mongoose from 'mongoose';

const deanPermissionSchema = new mongoose.Schema(
  {
    schoolId: { type: String, required: true, unique: true, trim: true },
    view: { type: Boolean, default: true },
    review: { type: Boolean, default: true },
    approve: { type: Boolean, default: true },
    forward: { type: Boolean, default: true },
    publish: { type: Boolean, default: false },
    resultApprovalRequired: { type: Boolean, default: true },
    export: { type: Boolean, default: true },
    // College-controlled authority: final university result stays with an exam role.
    finalResult: { type: Boolean, default: false },
    // Step 04.5 — explicit granular oversight / escalation authority.
    granularPermissions: { type: [String], default: undefined },
    granularDenials: { type: [String], default: undefined },
    updatedBy: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('DeanPermission', deanPermissionSchema);
