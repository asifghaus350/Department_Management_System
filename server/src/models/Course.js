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
    level: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('Course', courseSchema);
