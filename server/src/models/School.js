import mongoose from 'mongoose';

const schoolSchema = new mongoose.Schema(
  {
    schoolId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    code: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    currentTerm: { type: String, trim: true },
    deanId: { type: String, trim: true },
    status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
    createdBy: { type: String, trim: true, default: '' },
    archivedBy: { type: String, trim: true, default: '' },
    archivedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model('School', schoolSchema);
