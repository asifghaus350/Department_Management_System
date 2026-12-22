import mongoose from 'mongoose';

// Step 04.5 — academic escalation management for timetable, allocation and
// class-change disputes that cannot be resolved at departmental level.
// Every decision remains attributable to the real employee who made it.
const escalationSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    departmentId: { type: String, trim: true, default: '' },
    schoolId: { type: String, trim: true, default: '' },
    // The originating request (Timetable / TeachingAllocation / TimetableChange)
    originalType: {
      type: String,
      enum: ['Timetable', 'TeachingAllocation', 'TimetableChange', 'Academic'],
      default: 'Academic'
    },
    originalId: { type: String, trim: true, default: '' },
    // One active escalation per originating request prevents loops & duplicates.
    activeKey: { type: String, trim: true, default: '' },
    escalatedBy: { type: String, required: true, trim: true },
    escalatedByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    originalAuthority: { type: String, trim: true, default: '' },
    reviewingAuthority: { type: String, trim: true, default: '' },
    reason: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: [
        'NoEligibleReviewer', 'AcademicDisagreement', 'CrossDepartment',
        'UnresolvedAllocation', 'AuthorizedReviewRequest', 'SelfApprovalRouting'
      ],
      default: 'AuthorizedReviewRequest'
    },
    status: {
      type: String,
      enum: ['Pending', 'Under Review', 'Returned', 'Approved', 'Rejected', 'Resolved', 'Withdrawn'],
      default: 'Pending'
    },
    decision: { type: String, trim: true, default: '' },
    decisionRemarks: { type: String, trim: true, default: '' },
    decidedBy: { type: String, trim: true, default: '' },
    decidedByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    decidedRole: { type: String, trim: true, default: '' },
    decidedActingAssignmentId: { type: String, trim: true, default: '' },
    decidedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    history: {
      type: [
        {
          action: String,
          actor: String,
          role: String,
          actingRole: String,
          actingAssignmentId: String,
          fromStatus: String,
          toStatus: String,
          comment: String,
          at: { type: Date, default: Date.now }
        }
      ],
      default: []
    }
  },
  { timestamps: true }
);

escalationSchema.index({ collegeId: 1, status: 1, departmentId: 1 });
escalationSchema.index(
  { activeKey: 1 },
  { unique: true, partialFilterExpression: { activeKey: { $type: 'string', $gt: '' } } }
);

export default mongoose.model('AcademicEscalation', escalationSchema);
