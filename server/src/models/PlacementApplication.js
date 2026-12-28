import mongoose from 'mongoose';

// One application per student per placement drive.
const placementApplicationSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    driveId: { type: String, required: true, trim: true },
    rollno: { type: String, required: true, trim: true },
    studentName: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ['Applied', 'Shortlisted', 'Interview', 'Selected', 'Rejected'],
      default: 'Applied'
    },
    remark: { type: String, trim: true, default: '' },
    appliedAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

placementApplicationSchema.index({ driveId: 1, rollno: 1 }, { unique: true });

export default mongoose.model('PlacementApplication', placementApplicationSchema);