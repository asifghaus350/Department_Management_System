import mongoose from 'mongoose';

const courseSchema = new mongoose.Schema(
  {
    courseId: { type: String, required: true, unique: true, trim: true },
    schoolId: { type: String, trim: true },
    name: { type: String, required: true, trim: true },
    courseType: {
      type: String,
      enum: ['B.Tech', 'M.Tech', 'PhD', 'Diploma', 'School', 'Other'],
      default: 'B.Tech'
    },
    level: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
    createdBy: { type: String, trim: true, default: '' },
    archivedBy: { type: String, trim: true, default: '' },
    archivedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model('Course', courseSchema);
