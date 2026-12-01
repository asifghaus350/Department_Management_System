import mongoose from 'mongoose';

// College-configurable authority matrix for each HOD/department.
// Missing document = default allow (keeps existing departments working).
const hodPermissionSchema = new mongoose.Schema(
  {
    departmentId: { type: String, required: true, unique: true, trim: true },
    view: { type: Boolean, default: true },
    assign: { type: Boolean, default: true },
    approve: { type: Boolean, default: true },
    publish: { type: Boolean, default: false },
    export: { type: Boolean, default: true },
    finalResult: { type: Boolean, default: false },
    payroll: { type: Boolean, default: false },
    feeRefund: { type: Boolean, default: false },
    roleManagement: { type: Boolean, default: false },
    updatedBy: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('HodPermission', hodPermissionSchema);
