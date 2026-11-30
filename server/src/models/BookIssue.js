import mongoose from 'mongoose';

const bookIssueSchema = new mongoose.Schema(
  {
    bookId: { type: mongoose.Schema.Types.ObjectId, ref: 'Book', required: true },
    title: { type: String, trim: true },
    memberId: { type: String, required: true, trim: true },
    memberName: { type: String, trim: true },
    memberRole: { type: String, enum: ['student', 'faculty'], required: true },
    issueDate: { type: Date, default: Date.now },
    dueDate: { type: Date, required: true },
    returnDate: { type: Date },
    status: { type: String, enum: ['Issued', 'Returned'], default: 'Issued' },
    fine: { type: Number, default: 0 },
    remark: { type: String, trim: true }
  },
  { timestamps: true }
);

bookIssueSchema.index({ memberId: 1, status: 1 });

export default mongoose.model('BookIssue', bookIssueSchema);
