import mongoose from 'mongoose';

const paperSchema = new mongoose.Schema(
  {
    subjectId: { type: String, trim: true },
    subjectName: { type: String, trim: true },
    paperCode: { type: String, trim: true },
    type: { type: String, enum: ['Regular', 'Backlog'], default: 'Regular' },
    credits: { type: Number, default: 0 }
  },
  { _id: false }
);

// A student's exam form for one session. The acknowledgement number is the
// proof of submission shown to the student and used by the Exam Cell queue.
const examRegistrationSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    name: { type: String, trim: true, default: '' },
    courseId: { type: String, trim: true, default: '' },
    semesterId: { type: String, trim: true, default: '' },
    academicYear: { type: String, trim: true, default: '' },
    sessionId: { type: String, required: true, trim: true },
    papers: { type: [paperSchema], default: [] },
    examFee: { type: Number, min: 0, default: 0 },
    status: { type: String, enum: ['Submitted', 'Approved', 'Rejected'], default: 'Submitted' },
    acknowledgementNo: { type: String, required: true, trim: true, unique: true },
    submittedAt: { type: Date, default: Date.now },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null },
    remark: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

examRegistrationSchema.index({ rollno: 1, sessionId: 1 }, { unique: true });
examRegistrationSchema.index({ sessionId: 1, status: 1 });

export default mongoose.model('ExamRegistration', examRegistrationSchema);
