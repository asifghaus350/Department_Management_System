import mongoose from 'mongoose';

// Admin allowed a student to download the admit card even though a rule blocks it.
const admitOverrideSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    semesterId: { type: String, required: true, trim: true },
    reason: { type: String, required: true, trim: true },
    allowedBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

admitOverrideSchema.index({ rollno: 1, semesterId: 1 }, { unique: true });

export default mongoose.model('AdmitOverride', admitOverrideSchema);
