import mongoose from 'mongoose';

// All marks of one subject. Faculty fills it, submits it; admin can unlock and publishes the semester.
const markSheetSchema = new mongoose.Schema(
  {
    subjectId: { type: String, required: true, unique: true, trim: true },
    semesterId: { type: String, required: true, trim: true, index: true },
    status: { type: String, enum: ['Draft', 'Submitted'], default: 'Draft' },
    entries: [
      {
        _id: false,
        rollno: { type: String, required: true, trim: true },
        scores: { type: Map, of: Number, default: {} },
        absent: { type: Boolean, default: false }
      }
    ],
    updatedBy: { type: String, trim: true, default: '' },
    submittedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

markSheetSchema.index({ 'entries.rollno': 1 });

export default mongoose.model('MarkSheet', markSheetSchema);
