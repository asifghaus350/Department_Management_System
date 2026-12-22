import mongoose from 'mongoose';

// Temporary authority (for example an acting HOD) granted by the college
// admin. `assignedBy` is the decision authority; `createdBy` is the person
// who entered it; `acceptedBy` is the person who took up the role.
const actingAssignmentSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    identifier: { type: String, required: true, trim: true },
    name: { type: String, trim: true, default: '' },
    role: { type: String, enum: ['hod', 'dean', 'examCell'], required: true },
    departmentId: { type: String, trim: true, default: '' },
    schoolId: { type: String, trim: true, default: '' },
    from: { type: Date, default: Date.now },
    until: { type: Date, required: true },
    reason: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Pending Approval', 'Approved', 'Scheduled', 'Active', 'Accepted', 'Rejected', 'Declined', 'Cancelled', 'Revoked', 'Expired'], default: 'Pending Approval' },
    employeeAccountId: { type: mongoose.Schema.Types.ObjectId },
    approvedBy: String,
    approvedAt: Date,
    activatedAt: Date,
    assignedBy: { type: String, trim: true },
    createdBy: { type: String, trim: true },
    acceptedBy: { type: String, trim: true, default: '' },
    acceptedAt: { type: Date, default: null },
    revokedBy: { type: String, trim: true, default: '' },
    revokedAt: { type: Date, default: null },
    // Step 04.5 — granular delegated permissions. Absent/empty array means
    // "inherit the role baseline"; an explicit empty array grants nothing.
    delegatedPermissions: { type: [String], default: undefined },
    linkedRoleAssignmentId: { type: mongoose.Schema.Types.ObjectId, default: null },
    suspended: { type: Boolean, default: false },
    suspendedBy: { type: String, trim: true, default: '' },
    suspendedAt: { type: Date, default: null },
    handoverCompletedAt: { type: Date, default: null },
    rejectedBy: { type: String, trim: true, default: '' },
    rejectedAt: { type: Date, default: null },
    declinedBy: { type: String, trim: true, default: '' },
    declinedAt: { type: Date, default: null },
    declineReason: { type: String, trim: true, default: '' },
    cancelledBy: { type: String, trim: true, default: '' },
    cancelledAt: { type: Date, default: null },
    cancellationReason: { type: String, trim: true, default: '' },
    extensionReason: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

actingAssignmentSchema.index({ collegeId: 1, status: 1, until: 1 });
actingAssignmentSchema.index({ collegeId: 1, identifier: 1, role: 1, status: 1 });

export default mongoose.model('ActingAssignment', actingAssignmentSchema);
