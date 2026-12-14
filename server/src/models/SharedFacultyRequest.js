import mongoose from 'mongoose';

const historyItem = {
  _id: false,
  action: { type: String, trim: true },
  actor: { type: String, trim: true },
  role: { type: String, trim: true },
  comment: { type: String, trim: true },
  fromStatus: { type: String, trim: true },
  toStatus: { type: String, trim: true },
  at: { type: Date, default: Date.now }
};

const sharedFacultyRequestSchema = new mongoose.Schema(
  {
    requestId: { type: String, required: true, unique: true, trim: true },
    schoolId: { type: String, required: true, trim: true },
    fromDepartment: { type: String, required: true, trim: true },
    toDepartment: { type: String, required: true, trim: true },
    subjectId: { type: String, required: true, trim: true },
    subjectName: { type: String, trim: true },
    semesterId: { type: String, trim: true },
    section: { type: String, trim: true },
    labGroup: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true },
    requiredHours: { type: Number, default: 0 },
    proposedFacultyId: { type: String, trim: true },
    proposedFacultyName: { type: String, trim: true },
    startDate: { type: Date },
    endDate: { type: Date },
    reason: { type: String, trim: true },
    status: {
      type: String,
      enum: ['Pending HOD', 'Pending Dean', 'Approved', 'Rejected', 'Returned', 'Forwarded'],
      default: 'Pending HOD'
    },
    hodRecommendation: { type: String, trim: true },
    hodRecommendedBy: { type: String, trim: true },
    deanDecision: { type: String, trim: true },
    deanComment: { type: String, trim: true },
    pendingWith: { type: String, trim: true },
    allocationId: { type: mongoose.Schema.Types.ObjectId, ref: 'TeachingAllocation' },
    forwardedTo: { type: String, trim: true },
    history: [historyItem]
  },
  { timestamps: true }
);

sharedFacultyRequestSchema.index({ schoolId: 1, status: 1 });

export default mongoose.model('SharedFacultyRequest', sharedFacultyRequestSchema);
