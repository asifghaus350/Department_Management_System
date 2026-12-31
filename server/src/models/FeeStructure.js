import mongoose from 'mongoose';

export const FEE_CATEGORIES = ['Tuition', 'Exam', 'Lab', 'Library', 'Hostel', 'Transport', 'Development', 'Other'];

// Fee to be paid by every student of one semester (e.g. CS / BT1).
const feeStructureSchema = new mongoose.Schema(
  {
    courseId: { type: String, required: true, trim: true },
    semesterId: { type: String, required: true, unique: true, trim: true },
    session: { type: String, trim: true, default: '' }, // academic year, e.g. 2026-27
    heads: [
      {
        _id: false,
        name: { type: String, required: true, trim: true },
        category: { type: String, enum: FEE_CATEGORIES, default: 'Other' },
        amount: { type: Number, required: true, min: 0 }
      }
    ],
    dueDate: { type: Date, required: true },
    // Optional instalment plan. Amounts should add up to the total charges.
    installments: [
      {
        _id: false,
        label: { type: String, trim: true },
        amount: { type: Number, min: 0, required: true },
        dueDate: { type: Date, required: true }
      }
    ],
    allowPartial: { type: Boolean, default: true },
    lateFinePerDay: { type: Number, min: 0, default: 0 },
    maxLateFine: { type: Number, min: 0, default: 0 }, // 0 = no cap
    notes: { type: String, trim: true, default: '' },
    // X8: earlier versions, each with the moment it stopped applying. A student
    // who has left the semester is charged the version in force when they left.
    revisions: { type: [mongoose.Schema.Types.Mixed], default: [] }
  },
  { timestamps: true }
);

export default mongoose.model('FeeStructure', feeStructureSchema);
