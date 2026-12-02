import mongoose from 'mongoose';

const deanNoticeSchema = new mongoose.Schema(
  {
    schoolId: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    content: { type: String, required: true, trim: true },
    audience: {
      type: String,
      enum: ['school', 'departments', 'hods', 'faculty', 'students'],
      default: 'school'
    },
    departments: [{ type: String, trim: true }],
    publishDate: { type: Date, default: Date.now },
    expiresAt: { type: Date },
    createdBy: { type: String, trim: true }
  },
  { timestamps: true }
);

deanNoticeSchema.index({ schoolId: 1, publishDate: -1 });

export default mongoose.model('DeanNotice', deanNoticeSchema);
