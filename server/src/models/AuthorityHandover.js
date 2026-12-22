import mongoose from 'mongoose';

// Step 04.5 — pending responsibility handover when an acting appointment
// expires, is revoked, or is replaced. Preserves original requests without
// deleting or recreating them and prevents duplicate handover records.
const handoverSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    departmentId: { type: String, trim: true, default: '' },
    schoolId: { type: String, trim: true, default: '' },
    actingAssignmentId: { type: String, trim: true, default: '' },
    actingReference: { type: String, trim: true, default: '' },
    fromAuthority: { type: String, trim: true, default: '' },
    toAuthority: { type: String, trim: true, default: '' },
    handoverKey: { type: String, required: true, unique: true, trim: true },
    trigger: {
      type: String,
      enum: ['Expiry', 'Revocation', 'Replacement', 'ReturningHod', 'Suspension', 'LinkedRoleTermination'],
      default: 'Expiry'
    },
    entityType: { type: String, trim: true, default: '' },
    entityId: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Pending', 'HandedOver', 'Unassigned'], default: 'Pending' },
    createdBy: { type: String, trim: true, default: 'system' }
  },
  { timestamps: true }
);

handoverSchema.index({ collegeId: 1, departmentId: 1, status: 1 });

export default mongoose.model('AuthorityHandover', handoverSchema);
