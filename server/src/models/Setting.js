import mongoose from 'mongoose';

// Single document (key: 'global') holding institution-wide academic rules.
const settingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    minAttendance: { type: Number, min: 0, max: 100, default: 75 },
    admitRequireFees: { type: Boolean, default: true },
    admitRequireAttendance: { type: Boolean, default: true },
    admitReleaseDate: { type: Date, default: null },
    examTitle: { type: String, trim: true, default: 'End Semester Examination' },
    institutionName: { type: String, trim: true, default: 'Department Management System' }
  },
  { timestamps: true }
);

export default mongoose.model('Setting', settingSchema);
