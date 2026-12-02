import mongoose from 'mongoose';

const labBookingSchema = new mongoose.Schema(
  {
    schoolId: { type: String, required: true, trim: true },
    departmentId: { type: String, required: true, trim: true },
    labName: { type: String, required: true, trim: true },
    day: { type: String, required: true, trim: true },
    startTime: { type: String, required: true, trim: true },
    endTime: { type: String, required: true, trim: true },
    subjectId: { type: String, trim: true },
    facultyId: { type: String, trim: true },
    date: { type: Date },
    section: { type: String, trim: true },
    batch: { type: String, trim: true },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    alternatives: [{ day: String, startTime: String, endTime: String, labName: String }],
    requestedBy: { type: String, trim: true },
    approvedBy: { type: String, trim: true },
    comment: { type: String, trim: true }
  },
  { timestamps: true }
);

labBookingSchema.index({ schoolId: 1, labName: 1, day: 1 });

export default mongoose.model('LabBooking', labBookingSchema);
