import mongoose from 'mongoose';

// Which roles this college admin is allowed to grant. Without a record the
// admin may only grant non-sensitive roles (student / faculty).
const adminDelegationSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    identifier: { type: String, required: true, trim: true },
    allowedRoles: {
      type: [String],
      enum: ['admin', 'student', 'faculty', 'hod', 'dean', 'examCell', 'accounts'],
      default: ['student', 'faculty']
    },
    reference: { type: String, trim: true, default: '' },
    grantedBy: { type: String, trim: true, default: '' },
    validUntil: { type: Date, default: null },
    status: { type: String, enum: ['Active', 'Revoked'], default: 'Active' },
    note: { type: String, trim: true, default: '' },
    createdBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

adminDelegationSchema.index({ collegeId: 1, identifier: 1 }, { unique: true });

export default mongoose.model('AdminDelegation', adminDelegationSchema);
