import mongoose from 'mongoose';

const profileChangeRequestSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    role: { type: String, required: true },
    identifier: { type: String, required: true },
    name: { type: String, default: '' },
    field: { type: String, required: true },
    currentValue: { type: String, default: '' },
    requestedValue: { type: String, required: true },
    reason: { type: String, default: '' },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    reviewedBy: { type: String, default: '' },
    reviewNote: { type: String, default: '' },
    reviewedAt: { type: Date }
  },
  { timestamps: true }
);

profileChangeRequestSchema.index({ userId: 1, field: 1, status: 1 });

export default mongoose.model('ProfileChangeRequest', profileChangeRequestSchema);
