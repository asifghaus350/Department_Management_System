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
    submittedAt: { type: Date, default: null },
    // Setup snapshot at the time of entry, so old batches stay linked to the
    // syllabus and enrolment that were in force when the marks were recorded.
    batchId: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    syllabusVersion: { type: String, trim: true, default: '' },
    // Teaching context. A subject can be taught in several sections/lab groups;
    // each authorized context keeps its own marksheet.
    allocationId: { type: String, trim: true, default: '' },
    facultyId: { type: String, trim: true, default: '' },
    courseId: { type: String, trim: true, default: '' },
    section: { type: String, trim: true, default: '' },
    labGroup: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true, default: '' },
    sourceRequestId: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

markSheetSchema.index({ 'entries.rollno': 1 });

export default mongoose.model('MarkSheet', markSheetSchema);
