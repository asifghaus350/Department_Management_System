import mongoose from 'mongoose';

// A single conversation thread attached to any student request. The reviewer
// can ask for clarification; the student replies in the same request.
const requestThreadSchema = new mongoose.Schema(
  {
    // kind: attendance | profile | fee | admitCard | revaluation | leave | certificate | elective
    kind: { type: String, required: true, trim: true },
    // The original request's id (string form of ObjectId) or its reference number.
    reference: { type: String, required: true, trim: true },
    rollno: { type: String, required: true, trim: true },
    messages: [
      {
        _id: false,
        author: { type: String, trim: true },
        role: { type: String, trim: true },
        message: { type: String, required: true, trim: true },
        at: { type: Date, default: Date.now }
      }
    ]
  },
  { timestamps: true }
);

requestThreadSchema.index({ kind: 1, reference: 1 }, { unique: true });

export default mongoose.model('RequestThread', requestThreadSchema);