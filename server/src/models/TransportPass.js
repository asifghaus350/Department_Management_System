import mongoose from 'mongoose';

const transportPassSchema = new mongoose.Schema(
  {
    memberId: { type: String, required: true, trim: true },
    memberName: { type: String, trim: true },
    memberRole: { type: String, enum: ['student', 'faculty'], required: true },
    busNo: { type: String, required: true, trim: true },
    routeName: { type: String, trim: true },
    startDate: { type: Date, default: Date.now },
    endDate: { type: Date, required: true },
    fee: { type: Number, default: 0 },
    status: { type: String, enum: ['Active', 'Expired', 'Rejected'], default: 'Active' }
  },
  { timestamps: true }
);

transportPassSchema.index({ memberId: 1, status: 1 });

export default mongoose.model('TransportPass', transportPassSchema);
