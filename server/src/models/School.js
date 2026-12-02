import mongoose from 'mongoose';

const schoolSchema = new mongoose.Schema(
  {
    schoolId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    code: { type: String, trim: true },
    currentTerm: { type: String, trim: true },
    deanId: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('School', schoolSchema);
