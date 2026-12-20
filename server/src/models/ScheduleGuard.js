import mongoose from 'mongoose';

// One document per college + weekday. Publication acquires it with a single
// atomic findOneAndUpdate, so two concurrent publications cannot both pass a
// read-before-save conflict check. An expired lock is treated as abandoned.
const scheduleGuardSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    collegeId: { type: String, default: 'MAIN' },
    locked: { type: Boolean, default: false },
    lockedAt: { type: Date, default: null },
    owner: { type: String, default: '' }
  },
  { timestamps: true }
);

export default mongoose.model('ScheduleGuard', scheduleGuardSchema);
