import mongoose from 'mongoose';

const sectionSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    schoolId: { type: String, trim: true, default: '' },
    departmentId: { type: String, trim: true, default: '' },
    batchId: { type: String, trim: true, default: '' },
    code: { type: String, required: true, trim: true },
    name: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
    createdBy: { type: String, trim: true, default: '' },
    archivedBy: { type: String, trim: true, default: '' },
    archivedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

sectionSchema.index({ collegeId: 1, batchId: 1, code: 1 }, { unique: true });

export default mongoose.model('AcademicSection', sectionSchema);
