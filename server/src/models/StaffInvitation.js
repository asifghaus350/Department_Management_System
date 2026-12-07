import mongoose from 'mongoose';

// An invitation is the college admin's authorised way to offer a staff role.
// `invitedBy` recorded the decision, `acceptedBy` records who actually joined.
const staffInvitationSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    identifier: { type: String, required: true, trim: true },
    name: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true },
    role: {
      type: String,
      required: true,
      enum: ['faculty', 'hod', 'dean', 'examCell', 'admin']
    },
    departmentId: { type: String, trim: true, default: '' },
    schoolId: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ['Invited', 'Accepted', 'Declined', 'Revoked', 'Expired'],
      default: 'Invited'
    },
    authorized: { type: Boolean, default: false },
    note: { type: String, trim: true, default: '' },
    invitedBy: { type: String, trim: true },
    invitedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: null },
    decidedBy: { type: String, trim: true, default: '' },
    decidedAt: { type: Date, default: null },
    acceptedBy: { type: String, trim: true, default: '' },
    acceptedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

staffInvitationSchema.index({ collegeId: 1, status: 1 });
staffInvitationSchema.index({ identifier: 1, role: 1 });

export default mongoose.model('StaffInvitation', staffInvitationSchema);
