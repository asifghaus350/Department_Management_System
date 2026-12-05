import mongoose from 'mongoose';

const cardPaperSchema = new mongoose.Schema(
  {
    subjectId: String,
    subjectName: String,
    paperCode: String,
    type: { type: String, enum: ['Regular', 'Backlog'], default: 'Regular' },
    date: Date,
    time: String,
    reportingTime: String,
    venue: String
  },
  { _id: false }
);

// A stored, versioned admit card. Only an authorised Exam Cell action creates
// or reissues a card; students never see an issued card by default.
const admitCardSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    name: { type: String, trim: true, default: '' },
    courseId: { type: String, trim: true, default: '' },
    semesterId: { type: String, trim: true, default: '' },
    sessionId: { type: String, required: true, trim: true },
    version: { type: Number, default: 1, min: 1 },
    status: {
      type: String,
      enum: ['Not issued yet', 'On hold', 'Available', 'Reissued', 'Superseded'],
      default: 'Not issued yet'
    },
    holdReason: { type: String, trim: true, default: '' },
    papers: { type: [cardPaperSchema], default: [] },
    // Only approved values are copied here, so later profile edits never
    // silently change an already issued document.
    snapshot: {
      name: String,
      photo: String,
      enrollmentNo: String,
      programme: String,
      semester: String,
      session: String,
      centre: String,
      institutionName: String,
      examTitle: String,
      instructions: String
    },
    issuedBy: { type: String, trim: true, default: '' },
    issuedAt: { type: Date, default: null },
    registrationId: { type: mongoose.Schema.Types.ObjectId, ref: 'ExamRegistration', default: null }
  },
  { timestamps: true }
);

admitCardSchema.index({ rollno: 1, sessionId: 1, version: 1 }, { unique: true });
admitCardSchema.index({ sessionId: 1, status: 1 });

export default mongoose.model('AdmitCard', admitCardSchema);
