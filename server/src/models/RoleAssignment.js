import mongoose from 'mongoose';

// One authorised role for one user. An employee can hold several active
// assignments at once; `activeRole` in the JWT says which one is in use.
const roleAssignmentSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    identifier: { type: String, required: true, trim: true },
    userId: { type: String, trim: true, default: '' },
    name: { type: String, trim: true, default: '' },
    role: {
      type: String,
      required: true,
      enum: ['admin', 'student', 'faculty', 'hod', 'dean', 'examCell', 'accounts']
    },
    scopeType: {
      type: String,
      enum: ['college', 'school', 'department', 'self'],
      default: 'self'
    },
    scopeId: { type: String, trim: true, default: '' },
    startDate: { type: Date, default: Date.now },
    endDate: { type: Date, default: null },
    status: { type: String, enum: ['Active', 'Inactive', 'Revoked', 'Expired'], default: 'Active' },
    // Sensitive roles must cite the appointment / approval that authorised them.
    appointmentRef: { type: String, trim: true, default: '' },
    grantedBy: { type: String, trim: true, default: '' },
    delegatedBy: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },
    isPrimary: { type: Boolean, default: false },
    createdBy: { type: String, trim: true, default: '' },
    // Step 04.5 — link acting grants to their appointment and granular scope.
    actingAssignmentId: { type: mongoose.Schema.Types.ObjectId, default: null },
    delegatedPermissions: { type: [String], default: undefined }
  },
  { timestamps: true }
);

roleAssignmentSchema.index({ identifier: 1, role: 1, status: 1 });
roleAssignmentSchema.index({ collegeId: 1, scopeType: 1, scopeId: 1 });

export default mongoose.model('RoleAssignment', roleAssignmentSchema);
