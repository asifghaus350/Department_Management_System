import mongoose from 'mongoose';

// A team's submission against a project milestone, with guide feedback.
const projectSubmissionSchema = new mongoose.Schema(
  {
    // The college the record belongs to (second audit, HA3), stamped when it
    // is created. Older records have none; they are matched through the
    // person they belong to (requestCollegeFilter), not assumed to be MAIN.
    collegeId: { type: String, trim: true, index: true },
    projectId: { type: String, required: true, trim: true },
    milestoneTitle: { type: String, required: true, trim: true },
    team: { type: [String], default: [] },
    submittedBy: { type: String, trim: true, default: '' },
    file: { type: String, trim: true, default: '' },
    fileName: { type: String, trim: true, default: '' },
    note: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Submitted', 'Reviewed'], default: 'Submitted' },
    // Sent after the end of the milestone's due day (college time zone).
    late: { type: Boolean, default: false },
    feedback: { type: String, trim: true, default: '' },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

projectSubmissionSchema.index({ projectId: 1, milestoneTitle: 1 });

export default mongoose.model('ProjectSubmission', projectSubmissionSchema);