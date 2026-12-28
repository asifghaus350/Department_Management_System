import mongoose from 'mongoose';

const academicSessionSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    sessionId: { type: String, required: true, unique: true, trim: true },
    label: { type: String, required: true, trim: true },
    startDate: { type: Date },
    endDate: { type: Date },
    isCurrent: { type: Boolean, default: false },
    note: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('AcademicSession', academicSessionSchema);
