import mongoose from 'mongoose';

export const CHANGE_TYPES = ['Cancelled', 'Changed', 'Rescheduled', 'Substitute', 'RoomChange', 'Makeup'];

export const CHANGE_STATUSES = [
  'Draft', 'Pending', 'Returned', 'AwaitingSubstituteAcceptance',
  'Approved', 'Rejected', 'Withdrawn', 'Expired', 'Reversed', 'Completed'
];

// Statuses whose change is in force for the effective timetable.
export const EFFECTIVE_CHANGE_STATUSES = ['Approved', 'Completed'];

// One-day change to a published weekly slot: cancellation, room change,
// substitute faculty, reschedule, makeup or a combination. The permanent
// Timetable slot and the permanent teaching allocation are never modified.
// `activeKey` enforces one live request per occurrence (and per makeup target)
// while keeping rejected/withdrawn/reversed history.
const timetableChangeSchema = new mongoose.Schema(
  {
    slotId: { type: mongoose.Schema.Types.ObjectId, ref: 'Timetable', required: true },
    // Stable identity of the original occurrence: `${slotId}|${date}`.
    occurrenceKey: { type: String, trim: true, default: '' },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    courseId: { type: String, trim: true },
    semesterId: { type: String, trim: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // original session date
    type: {
      type: String,
      enum: CHANGE_TYPES,
      required: true
    },
    // Legacy documents without an explicit status are treated as Approved.
    status: {
      type: String,
      enum: CHANGE_STATUSES,
      default: 'Approved'
    },
    // True while this document occupies its activeKey slot. Terminal states
    // set this to false so history is preserved and a new request can be made.
    active: { type: Boolean, default: true },
    activeKey: { type: String, trim: true, default: '' },

    // Snapshot of the original published occurrence (never overwritten).
    original: {
      day: { type: String, trim: true, default: '' },
      time: { type: String, trim: true, default: '' },
      startTime: { type: String, trim: true, default: '' },
      endTime: { type: String, trim: true, default: '' },
      roomno: { type: String, trim: true, default: '' },
      facultyId: { type: String, trim: true, default: '' },
      facultyName: { type: String, trim: true, default: '' },
      subjectId: { type: String, trim: true, default: '' },
      section: { type: String, trim: true, default: '' },
      labGroup: { type: String, trim: true, default: '' },
      batch: { type: String, trim: true, default: '' },
      classType: { type: String, trim: true, default: '' }
    },

    roomno: { type: String, trim: true, default: '' },
    substituteFacultyId: { type: String, trim: true, default: '' },
    substituteFacultyName: { type: String, trim: true, default: '' },
    newDate: { type: String, trim: true, default: '' },
    newStartTime: { type: String, trim: true, default: '' },
    newEndTime: { type: String, trim: true, default: '' },
    // Missed/cancelled occurrence date a makeup class replaces.
    makeupForDate: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },

    requestedBy: { type: String, trim: true, default: '' },
    requestedByRole: { type: String, trim: true, default: '' },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, default: '' },
    decisionBy: { type: String, trim: true, default: '' },
    decisionRole: { type: String, trim: true, default: '' },
    withdrawnBy: { type: String, trim: true, default: '' },
    withdrawnAt: { type: Date, default: null },
    reversedBy: { type: String, trim: true, default: '' },
    reversedAt: { type: Date, default: null },
    reverseReason: { type: String, trim: true, default: '' },
    activatedAt: { type: Date, default: null },
    expiredAt: { type: Date, default: null },
    substituteAcceptedAt: { type: Date, default: null },
    substituteRespondedAt: { type: Date, default: null },
    substituteDeclinedReason: { type: String, trim: true, default: '' },

    createdBy: { type: String, trim: true, default: '' },
    updatedBy: { type: String, trim: true, default: '' },
    // Step 04.5 — real employee identity, self-approval routing and handover.
    createdByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    reviewedByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    routedTo: { type: String, trim: true, default: '' },
    routingHistory: {
      type: [
        {
          from: String,
          to: String,
          reason: String,
          at: { type: Date, default: Date.now }
        }
      ],
      default: []
    },
    escalationId: { type: mongoose.Schema.Types.ObjectId, default: null },
    handoverTo: { type: String, trim: true, default: '' },
    handoverAt: { type: Date, default: null }
  },
  { timestamps: true }
);

// Partial unique index preserves atomic one-active-change protection per
// occurrence while allowing a full lifecycle history. Legacy rows with an
// empty activeKey (if any) are not constrained by this index.
timetableChangeSchema.index(
  { activeKey: 1 },
  { unique: true, partialFilterExpression: { activeKey: { $type: 'string', $gt: '' } } }
);
timetableChangeSchema.index({ slotId: 1, date: 1 });
timetableChangeSchema.index({ semesterId: 1, date: 1 });
timetableChangeSchema.index({ semesterId: 1, newDate: 1 });
timetableChangeSchema.index({ collegeId: 1, status: 1 });
timetableChangeSchema.index({ requestedBy: 1, createdAt: -1 });
timetableChangeSchema.index({ substituteFacultyId: 1, status: 1 });

export default mongoose.model('TimetableChange', timetableChangeSchema);
