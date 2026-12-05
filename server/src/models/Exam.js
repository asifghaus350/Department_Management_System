import mongoose from 'mongoose';

const examSchema = new mongoose.Schema(
  {
    subjectId: { type: String, required: true, trim: true },
    subjectName: { type: String, trim: true },
    date: { type: Date, required: true },
    time: { type: String, trim: true },
    room: { type: String, trim: true },
    // Exam session identity and published schedule details.
    sessionId: { type: String, trim: true, default: '' },
    paperCode: { type: String, trim: true, default: '' },
    reportingTime: { type: String, trim: true, default: '' },
    venue: { type: String, trim: true, default: '' },
    examType: { type: String, enum: ['Regular', 'Backlog'], default: 'Regular' }
  },
  { timestamps: true }
);

export default mongoose.model('Exam', examSchema);
