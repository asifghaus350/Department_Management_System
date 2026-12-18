import mongoose from 'mongoose';

// A one-day change to a published weekly slot: cancellation, room change,
// substitute faculty or a move to another date/time. One record per slot per date.
const timetableChangeSchema = new mongoose.Schema(
  {
    slotId: { type: mongoose.Schema.Types.ObjectId, ref: 'Timetable', required: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    courseId: { type: String, trim: true },
    semesterId: { type: String, trim: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // original session date
    type: {
      type: String,
      enum: ['Cancelled', 'Changed', 'Rescheduled'],
      required: true
    },
    roomno: { type: String, trim: true, default: '' },
    substituteFacultyId: { type: String, trim: true, default: '' },
    substituteFacultyName: { type: String, trim: true, default: '' },
    newDate: { type: String, trim: true, default: '' },
    newStartTime: { type: String, trim: true, default: '' },
    newEndTime: { type: String, trim: true, default: '' },
    reason: { type: String, trim: true, default: '' },
    createdBy: { type: String, trim: true }
  },
  { timestamps: true }
);

timetableChangeSchema.index({ slotId: 1, date: 1 }, { unique: true });
timetableChangeSchema.index({ semesterId: 1, date: 1 });
timetableChangeSchema.index({ semesterId: 1, newDate: 1 });

export default mongoose.model('TimetableChange', timetableChangeSchema);
