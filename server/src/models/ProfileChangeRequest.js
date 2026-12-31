import mongoose from 'mongoose';

const documentSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true },
    file: { type: String, trim: true },
    size: { type: Number, default: 0 },
    mimeType: { type: String, trim: true }
  },
  { _id: false }
);

const profileChangeRequestSchema = new mongoose.Schema(
  {
    // The college the record belongs to (second audit, HA3), stamped when it
    // is created. Older records have none; they are matched through the
    // person they belong to (requestCollegeFilter), not assumed to be MAIN.
    collegeId: { type: String, trim: true, index: true },
    reference: { type: String, trim: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    role: { type: String, required: true },
    identifier: { type: String, required: true },
    name: { type: String, default: '' },
    // Routing: the reviewing office is scoped by department / school.
    departmentId: { type: String, default: '' },
    schoolId: { type: String, default: '' },
    field: { type: String, required: true },
    currentValue: { type: String, default: '' },
    requestedValue: { type: String, required: true },
    reason: { type: String, default: '' },
    documents: { type: [documentSchema], default: [] },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'withdrawn'], default: 'pending' },
    withdrawnAt: { type: Date, default: null },
    verifiedBy: { type: String, default: '' },
    verifiedAt: { type: Date, default: null },
    verificationNote: { type: String, default: '' },
    reviewedBy: { type: String, default: '' },
    reviewNote: { type: String, default: '' },
    reviewedAt: { type: Date }
  },
  { timestamps: true }
);

profileChangeRequestSchema.index({ userId: 1, field: 1, status: 1 });
// One open request at a time, enforced by the database too (B15): two
// simultaneous submissions cannot both pass the check-then-create.
profileChangeRequestSchema.index({ userId: 1, role: 1, field: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_change_per_field' });

export default mongoose.model('ProfileChangeRequest', profileChangeRequestSchema);
