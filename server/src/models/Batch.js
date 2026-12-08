import mongoose from 'mongoose';

// e.g. B.Tech CSE, batch 2025-29, Semester 3, Section A.
const batchSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    schoolId: { type: String, trim: true, default: '' },
    departmentId: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    batchId: { type: String, required: true, unique: true, trim: true },
    startYear: { type: Number, default: null },
    endYear: { type: Number, default: null },
    sections: { type: [String], default: [] },
    labGroups: { type: [String], default: [] },
    status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
    createdBy: { type: String, trim: true, default: '' },
    archivedBy: { type: String, trim: true, default: '' },
    archivedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model('Batch', batchSchema);
