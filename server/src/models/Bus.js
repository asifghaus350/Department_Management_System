import mongoose from 'mongoose';

const busSchema = new mongoose.Schema(
  {
    busNo: { type: String, required: true, unique: true, trim: true },
    routeName: { type: String, required: true, trim: true },
    driverName: { type: String, trim: true },
    capacity: { type: Number, default: 40, min: 1 },
    timing: { type: String, trim: true },
    stoppages: [{ type: String, trim: true }],
    status: { type: String, enum: ['Active', 'Inactive'], default: 'Active' }
  },
  { timestamps: true }
);

export default mongoose.model('Bus', busSchema);
