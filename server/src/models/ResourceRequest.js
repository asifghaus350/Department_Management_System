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

const resourceRequestSchema = new mongoose.Schema(
  {
    schoolId: { type: String, required: true, trim: true },
    departmentId: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ['Lab hours', 'Resource', 'Event', 'Budget', 'Other'],
      default: 'Resource'
    },
    title: { type: String, required: true, trim: true },
    details: { type: String, trim: true },
    requestedHours: { type: Number, default: 0 },
    budget: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['Pending Dean', 'Forwarded', 'Approved', 'Rejected', 'Returned'],
      default: 'Pending Dean'
    },
    forwardedTo: { type: String, trim: true },
    deanComment: { type: String, trim: true },
    pendingWith: { type: String, trim: true },
    history: [historyItem]
  },
  { timestamps: true }
);

resourceRequestSchema.index({ schoolId: 1, status: 1 });

export default mongoose.model('ResourceRequest', resourceRequestSchema);
