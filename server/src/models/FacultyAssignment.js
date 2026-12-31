import mongoose from 'mongoose';

const facultyAssignmentSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    semesterId: { type: String, trim: true },
    subjectId: { type: String, trim: true },
    assignmentName: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    dueDate: { type: Date },
    section: { type: String, trim: true, default: '' },
    // Authorized scope resolved from the faculty's approved teaching allocation.
    sections: { type: [String], default: [] },
    labGroup: { type: String, trim: true, default: '' },
    labGroups: { type: [String], default: [] },
    batch: { type: String, trim: true, default: '' },
    courseId: { type: String, trim: true, default: '' },
    scopeSource: { type: String, trim: true, default: '' },
    requestId: { type: String, trim: true, default: '' },
    acceptedTypes: { type: [String], default: ['.pdf', '.doc', '.docx', '.zip'] },
    maxSizeMb: { type: Number, min: 1, max: 25, default: 10 },
    allowLate: { type: Boolean, default: false },
    lateUntil: { type: Date, default: null },
    allowResubmission: { type: Boolean, default: true },
    maxMarks: { type: Number, min: 0, default: 0 }, // 0 = not graded
    marksPublished: { type: Boolean, default: false },
    createdBy: { type: String, trim: true },
    // X6: true when the assignment was set for the whole scope (no hand-picked
    // students). A student who joins that scope later still receives it while
    // it is open. Unknown (false) for assignments created before this field.
    openScope: { type: Boolean, default: false },
    courseIds: { type: [String], default: [] }
  },
  { timestamps: true }
);

export default mongoose.model('FacultyAssignment', facultyAssignmentSchema);
