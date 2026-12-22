import mongoose from 'mongoose';

const auditLogSchema = new mongoose.Schema(
  {
    schoolId: { type: String, trim: true },
    departmentId: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    actor: { type: String, required: true, trim: true },
    role: { type: String, required: true, trim: true },
    actingRole: { type: String, trim: true, default: '' },
    // Who had the authority to decide, and who physically entered the change.
    decisionBy: { type: String, trim: true, default: '' },
    enteredBy: { type: String, trim: true, default: '' },
    action: { type: String, required: true, trim: true },
    entityType: { type: String, trim: true },
    entityId: { type: String, trim: true },
    fromStatus: { type: String, trim: true },
    toStatus: { type: String, trim: true },
    comment: { type: String, trim: true },
    // Timetable-change audit detail: trusted request/timetable/occurrence
    // references plus sanitized previous/updated snapshots and the reason.
    reference: { type: String, trim: true, default: '' },
    requestId: { type: String, trim: true, default: '' },
    timetableId: { type: String, trim: true, default: '' },
    originalOccurrence: { type: String, trim: true, default: '' },
    previousValues: { type: mongoose.Schema.Types.Mixed, default: null },
    updatedValues: { type: mongoose.Schema.Types.Mixed, default: null },
    reason: { type: String, trim: true, default: '' },
    effectiveRole: { type: String, trim: true, default: '' },
    // Step 04.5 — exact acting chain and real employee identity.
    actingAssignmentId: { type: String, trim: true, default: '' },
    linkedRoleAssignmentId: { type: String, trim: true, default: '' },
    employeeId: { type: String, trim: true, default: '' },
    at: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

auditLogSchema.index({ schoolId: 1, at: -1 });

export default mongoose.model('AuditLog', auditLogSchema);
