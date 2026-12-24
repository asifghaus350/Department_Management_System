import mongoose from 'mongoose';

const studentSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, unique: true, trim: true },
    enroll: { type: String, trim: true },
    password: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    courseId: { type: String, trim: true },
    schoolId: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    createdBy: { type: String, trim: true, default: '' },
    // Enrolment snapshot: which approved batch/version this student joined with.
    batchId: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    syllabusVersion: { type: String, trim: true, default: '' },
    semesterId: { type: String, trim: true },
    section: { type: String, trim: true },
    labGroup: { type: String, trim: true },
    session: { type: String, trim: true },
    percentage: { type: Number },
    dob: { type: Date },
    address: { type: String, trim: true },
    alternateEmail: { type: String, trim: true, lowercase: true },
    emergencyContactName: { type: String, trim: true },
    emergencyContactPhone: { type: String, trim: true },
    photo: { type: String, trim: true },
    // Enrolment record — managed by authorized staff only.
    admissionBatch: { type: String, trim: true }, // e.g. 2023-27
    academicYear: { type: String, trim: true }, // e.g. 2025-26
    enrolledOn: { type: Date, default: null }, // joined the current semester; earlier classes are not counted
    enrolmentStatus: {
      type: String,
      enum: ['Active', 'Provisional', 'Suspended', 'Detained', 'Withdrawn', 'Graduated'],
      default: 'Active'
    },
    // Optional date on which a withdrawn/graduated student exited; historical
    // dates before this remain part of that date's roster and reports.
    exitedOn: { type: Date, default: null },
    accountStatus: { type: String, enum: ['Active', 'Suspended', 'Inactive'], default: 'Active' },
    admissionRoute: {
      type: String,
      enum: ['fresh', 'lateral', 'transfer', 'entrance'],
      default: 'fresh'
    },
    entranceExam: { type: String, trim: true },
    activatedAt: { type: Date, default: Date.now },
    // Earlier placements (semester / section / lab group), kept on promotion or transfer
    // so the old academic record stays reachable.
    semesterHistory: [{
      _id: false,
      semesterId: String,
      section: String,
      labGroup: String,
      academicYear: String,
      until: Date,
      effectiveDate: Date,
      decisionRef: String,
      decidedBy: String
    }],
    // Self-service settings.
    phoneVerifiedAt: { type: Date, default: null },
    alternateEmailVerifiedAt: { type: Date, default: null },
    notificationPrefs: {
      announcements: { type: Boolean, default: true },
      academics: { type: Boolean, default: true },
      exams: { type: Boolean, default: true },
      fees: { type: Boolean, default: true },
      requests: { type: Boolean, default: true },
      email: { type: Boolean, default: false },
      sms: { type: Boolean, default: false }
    },
    passwordChanged: { type: Boolean, default: false }
  },
  { timestamps: true }
);

export default mongoose.model('Student', studentSchema);
