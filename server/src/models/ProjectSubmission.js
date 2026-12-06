import mongoose from 'mongoose';

// A team's submission against a project milestone, with guide feedback.
const projectSubmissionSchema = new mongoose.Schema(
  {
    projectId: { type: String, required: true, trim: true },
    milestoneTitle: { type: String, required: true, trim: true },
    team: { type: [String], default: [] },
    submittedBy: { type: String, trim: true, default: '' },
    file: { type: String, trim: true, default: '' },
    fileName: { type: String, trim: true, default: '' },
    note: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Submitted', 'Reviewed'], default: 'Submitted' },
    feedback: { type: String, trim: true, default: '' },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

projectSubmissionSchema.index({ projectId: 1, milestoneTitle: 1 });

export default mongoose.model('ProjectSubmission', projectSubmissionSchema);