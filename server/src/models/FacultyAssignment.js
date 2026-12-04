import mongoose from 'mongoose';

const facultyAssignmentSchema = new mongoose.Schema(
  {
    semesterId: { type: String, trim: true },
    subjectId: { type: String, trim: true },
    assignmentName: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    dueDate: { type: Date },
    section: { type: String, trim: true, default: '' },
    acceptedTypes: { type: [String], default: ['.pdf', '.doc', '.docx', '.zip'] },
    maxSizeMb: { type: Number, min: 1, max: 25, default: 10 },
    allowLate: { type: Boolean, default: false },
    lateUntil: { type: Date, default: null },
    allowResubmission: { type: Boolean, default: true },
    maxMarks: { type: Number, min: 0, default: 0 }, // 0 = not graded
    marksPublished: { type: Boolean, default: false },
    createdBy: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('FacultyAssignment', facultyAssignmentSchema);
