import mongoose from 'mongoose';

const busSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    busNo: { type: String, required: true, unique: true, trim: true },
    routeName: { type: String, required: true, trim: true },
    driverName: { type: String, trim: true },
    capacity: { type: Number, default: 40, min: 1 },
    timing: { type: String, trim: true },
    stoppages: [{ type: String, trim: true }],
    // Pass fee for this route, set by the office. A pass request always takes
    // its fee from here, never from the applicant.
    fee: { type: Number, default: 0, min: 0 },
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' }
  },
  { timestamps: true }
);

export default mongoose.model('Bus', busSchema);
