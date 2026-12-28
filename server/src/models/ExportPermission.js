import mongoose from 'mongoose';

// Separate authority for exporting sensitive personal / academic / financial
// data. Reporting screens and non-sensitive exports do not require this.
const exportPermissionSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    identifier: { type: String, required: true, trim: true },
    allowedKinds: {
      type: [String],
      enum: ['personal', 'academic', 'financial'],
      default: []
    },
    reference: { type: String, trim: true, default: '' },
    grantedBy: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Active', 'Revoked'], default: 'Active' },
    createdBy: { type: String, trim: true, default: '' },
    revokedBy: { type: String, trim: true, default: '' },
    revokedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

exportPermissionSchema.index({ collegeId: 1, identifier: 1 }, { unique: true });

export default mongoose.model('ExportPermission', exportPermissionSchema);
