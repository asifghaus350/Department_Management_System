import mongoose from 'mongoose';

// Single document (key: 'global') holding institution-wide academic rules.
const settingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    minAttendance: { type: Number, min: 0, max: 100, default: 75 },
    // Attendance policy
    attendanceLockDays: { type: Number, min: 0, max: 60, default: 3 }, // register locks N days after the class
    odCountsAsPresent: { type: Boolean, default: true }, // approved OD days count as present
    leaveExcludedFromAttendance: { type: Boolean, default: false }, // approved leave days are not counted
    admitRequireFees: { type: Boolean, default: true },
    admitRequireAttendance: { type: Boolean, default: true },
    admitReleaseDate: { type: Date, default: null },
    // College policy: exam registration is only offered when enabled.
    examRegistrationEnabled: { type: Boolean, default: false },
    examTitle: { type: String, trim: true, default: 'End Semester Examination' },
    institutionName: { type: String, trim: true, default: 'Department Management System' },
    // Shown to students when online payment is not available (bank details, UPI ID, counter hours).
    feePaymentInfo: { type: String, trim: true, default: '' },
    // Student services the college has enabled. Disabled services are hidden
    // from the student portal (no dead links).
    services: {
      library: { type: Boolean, default: true },
      placements: { type: Boolean, default: false },
      projects: { type: Boolean, default: false },
      certificates: { type: Boolean, default: true },
      hostel: { type: Boolean, default: false },
      transport: { type: Boolean, default: false }
    },
    // Optional Step 04.3 scheduling policy. Empty arrays mean "not configured":
    // the conflict service reports this honestly instead of claiming a verified
    // calendar. No institution-specific rule is hardcoded in the service.
    timetablePolicy: {
      holidays: [{ date: String, reason: String }],
      nonWorkingDays: [String],
      breaks: [{ label: String, startTime: String, endTime: String }],
      roomCapacityEnforcement: { type: String, enum: ['warn', 'block', ''], default: '' }
    }
  },
  { timestamps: true }
);

export default mongoose.model('Setting', settingSchema);
