import mongoose from 'mongoose';

// One bulk-import file and the rows the system refused. Created by the
// existing students/marks import endpoints; resolved only by an authorised
// college admin, with the resolution and actor stored for the audit trail.
const rejectedRowSchema = new mongoose.Schema(
  {
    row: { type: Number, default: 0 },
    values: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },
    resolved: { type: Boolean, default: false },
    resolution: { type: String, trim: true, default: '' },
    resolvedBy: { type: String, trim: true, default: '' },
    resolvedAt: { type: Date, default: null }
  },
  { _id: true }
);

const importBatchSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    kind: { type: String, enum: ['students', 'marks'], required: true },
    fileName: { type: String, trim: true, default: '' },
    totalRows: { type: Number, default: 0 },
    acceptedRows: { type: Number, default: 0 },
    rejectedRows: { type: [rejectedRowSchema], default: [] },
    status: { type: String, enum: ['Review needed', 'Resolved', 'Partially resolved'], default: 'Review needed' },
    uploadedBy: { type: String, trim: true, default: '' },
    uploadedAt: { type: Date, default: Date.now },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

importBatchSchema.index({ collegeId: 1, status: 1 });

export default mongoose.model('ImportBatch', importBatchSchema);
