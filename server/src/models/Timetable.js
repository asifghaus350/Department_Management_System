import mongoose from 'mongoose';

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];

const timetableSchema = new mongoose.Schema(
  {
    semesterId: { type: String, required: true, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    schoolId: { type: String, trim: true, default: '' },
    departmentId: { type: String, trim: true, default: '' },
    day: { type: String, required: true, enum: DAYS, uppercase: true, trim: true },
    time: { type: String, required: true, trim: true },
    startTime: { type: String, trim: true },
    endTime: { type: String, trim: true },
    courseId: { type: String, trim: true },
    subjectId: { type: String, trim: true },
    facultyId: { type: String, trim: true, default: '' },
    teachingAllocationId: { type: String, trim: true, default: '' },
    programmeId: { type: String, trim: true, default: '' },
    academicSession: { type: String, trim: true, default: '' },
    academicYear: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true },
    section: { type: String, trim: true },
    labGroup: { type: String, trim: true },
    roomno: { type: String, trim: true },
    roomId: { type: String, trim: true, default: '' },
    classType: { type: String, enum: ['Lecture', 'Lab', 'Tutorial'], default: 'Lecture' },
    status: {
      type: String,
      enum: ['Approved', 'Pending', 'Rejected'],
      default: 'Pending'
    },
    remark: { type: String, trim: true },
    approvedBy: { type: String, trim: true },
    approvedAt: { type: Date },
    publishedBy: { type: String, trim: true },
    publishedAt: { type: Date },
    // Optional recurrence bounds (ISO date). Legacy slots without these are
    // treated as open-ended so historic timetables remain readable.
    effectiveFrom: { type: String, trim: true, default: '' },
    effectiveUntil: { type: String, trim: true, default: '' },
    createdBy: { type: String, trim: true, default: '' },
    // Step 04.5 — preserve the acting authority that approved/published.
    approvedByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    publishedByEmployeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
    actingAssignmentRef: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

timetableSchema.index({ semesterId: 1, day: 1, time: 1 });

export default mongoose.model('Timetable', timetableSchema);
