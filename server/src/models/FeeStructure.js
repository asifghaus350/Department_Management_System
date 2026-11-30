import mongoose from 'mongoose';

// Fee to be paid by every student of one semester (e.g. CS / BT1).
const feeStructureSchema = new mongoose.Schema(
  {
    courseId: { type: String, required: true, trim: true },
    semesterId: { type: String, required: true, unique: true, trim: true },
    session: { type: String, trim: true, default: '' }, // e.g. 2026-27
    heads: [
      {
        _id: false,
        name: { type: String, required: true, trim: true },
        amount: { type: Number, required: true, min: 0 }
      }
    ],
    dueDate: { type: Date, required: true },
    lateFinePerDay: { type: Number, min: 0, default: 0 },
    maxLateFine: { type: Number, min: 0, default: 0 }, // 0 = no cap
    notes: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

export default mongoose.model('FeeStructure', feeStructureSchema);
