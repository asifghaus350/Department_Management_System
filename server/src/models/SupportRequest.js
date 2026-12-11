import mongoose from 'mongoose';

const historyItem = new mongoose.Schema(
  {
    action: { type: String, trim: true },
    actor: { type: String, trim: true },
    role: { type: String, trim: true },
    fromOwner: { type: String, trim: true, default: '' },
    toOwner: { type: String, trim: true, default: '' },
    note: { type: String, trim: true, default: '' },
    at: { type: Date, default: Date.now }
  },
  { _id: true }
);

// Workflow metadata around an existing request. The source record (profile
// correction, fee complaint, admit correction, marks review) stays the source
// of truth; this document tracks routing, owner, forwarding and final response.
const supportRequestSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    kind: {
      type: String,
      required: true,
      enum: ['profile', 'fee', 'admitCard', 'revaluation']
    },
    sourceRef: { type: String, trim: true, default: '' },
    rollno: { type: String, required: true, trim: true, index: true },
    title: { type: String, trim: true, default: '' },
    requestType: { type: String, trim: true, default: '' },
    currentOwner: { type: String, trim: true, default: 'Unassigned' },
    status: {
      type: String,
      enum: ['Open', 'In review', 'Forwarded', 'Resolved', 'Rejected'],
      default: 'Open'
    },
    assignedBy: { type: String, trim: true, default: '' },
    forwardedBy: { type: String, trim: true, default: '' },
    forwardedAt: { type: Date, default: null },
    forwardNote: { type: String, trim: true, default: '' },
    decision: { type: String, trim: true, default: '' },
    decisionBy: { type: String, trim: true, default: '' },
    decisionAt: { type: Date, default: null },
    response: { type: String, trim: true, default: '' },
    history: { type: [historyItem], default: [] }
  },
  { timestamps: true }
);

supportRequestSchema.index({ collegeId: 1, status: 1, currentOwner: 1 });
supportRequestSchema.index({ kind: 1, sourceRef: 1 }, { unique: true });

export default mongoose.model('SupportRequest', supportRequestSchema);
