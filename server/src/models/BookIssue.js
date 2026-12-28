import mongoose from 'mongoose';

const bookIssueSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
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
    // A student may only announce a return; the library confirms receipt,
    // which is when the copy is freed and the fine is fixed.
    returnRequestedAt: { type: Date, default: null },
    returnRequestNote: { type: String, trim: true, default: '' },
    receivedBy: { type: String, trim: true, default: '' },
    remark: { type: String, trim: true }
  },
  { timestamps: true }
);

bookIssueSchema.index({ memberId: 1, status: 1 });

export default mongoose.model('BookIssue', bookIssueSchema);
