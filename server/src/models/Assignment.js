import mongoose from 'mongoose';

const assignmentSchema = new mongoose.Schema(
  {
    facultyAssignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'FacultyAssignment' },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    semesterId: { type: String, trim: true },
    rollno: { type: String, required: true, trim: true },
    subjectId: { type: String, trim: true },
    section: { type: String, trim: true, default: '' },
    labGroup: { type: String, trim: true, default: '' },
    courseId: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true, default: '' },
    assignmentName: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    dueDate: { type: Date },
    answer: { type: String, default: '' },
    submissionFile: { type: String, trim: true },
    submissionName: { type: String, trim: true },
    submittedAt: { type: Date },
    completionStatus: { type: String, enum: ['Complete', 'Incomplete'], default: 'Incomplete' },
    // Draft: saved but not handed in. Only a final submit sets submittedAt / receiptNo.
    submissionStatus: { type: String, enum: ['Not started', 'Draft', 'Submitted'], default: 'Not started' },
    draftAnswer: { type: String, default: '' },
    draftFile: { type: String, trim: true, default: '' },
    draftFileName: { type: String, trim: true, default: '' },
    draftFileSize: { type: Number, default: 0 },
    draftSavedAt: { type: Date, default: null },
    late: { type: Boolean, default: false },
    attempts: { type: Number, default: 0 },
    receiptNo: { type: String, trim: true, default: '' },
    submissionHistory: [{ _id: false, receiptNo: String, file: String, fileName: String, submittedAt: Date, late: Boolean }],
    marks: { type: Number, default: null },
    feedback: { type: String, trim: true, default: '' },
    gradedBy: { type: String, trim: true, default: '' },
    gradedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

assignmentSchema.index({ rollno: 1, facultyAssignmentId: 1 }, { unique: true });

export default mongoose.model('Assignment', assignmentSchema);
