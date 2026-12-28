import mongoose from 'mongoose';

// A placement drive published by the placement cell. Eligibility is expressed
// as course / minimum percentage / allowed semesters, so only eligible students
// see and can apply to it.
const placementDriveSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    driveId: { type: String, required: true, trim: true, unique: true },
    company: { type: String, required: true, trim: true },
    role: { type: String, required: true, trim: true },
    package: { type: String, trim: true, default: '' },
    location: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    eligibility: {
      courseIds: { type: [String], default: [] }, // empty = all programmes
      minPercentage: { type: Number, default: 0 },
      semesters: { type: [String], default: [] } // empty = all semesters
    },
    applicationDeadline: { type: Date, required: true },
    driveDate: { type: Date, default: null },
    status: { type: String, enum: ['Draft', 'Published', 'Closed'], default: 'Draft' },
    createdBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

placementDriveSchema.index({ status: 1, applicationDeadline: 1 });

export default mongoose.model('PlacementDrive', placementDriveSchema);