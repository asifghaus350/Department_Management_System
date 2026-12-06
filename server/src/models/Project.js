import mongoose from 'mongoose';

const milestoneSchema = new mongoose.Schema(
  {
    _id: false,
    title: { type: String, required: true, trim: true },
    dueDate: { type: Date, default: null },
    description: { type: String, trim: true, default: '' }
  }
);

// A project assigned to a student team with a faculty guide and milestones.
const projectSchema = new mongoose.Schema(
  {
    projectId: { type: String, required: true, trim: true, unique: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    semesterId: { type: String, trim: true, default: '' },
    courseId: { type: String, trim: true, default: '' },
    team: [{ type: String, trim: true }], // roll numbers
    guideId: { type: String, trim: true, default: '' },
    guideName: { type: String, trim: true, default: '' },
    milestones: { type: [milestoneSchema], default: [] },
    status: { type: String, enum: ['Active', 'Completed'], default: 'Active' },
    createdBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

projectSchema.index({ team: 1, status: 1 });

export default mongoose.model('Project', projectSchema);