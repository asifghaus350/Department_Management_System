import mongoose from 'mongoose';

const announcementSchema = new mongoose.Schema(
  {
    title: { type: String, trim: true },
    content: { type: String, required: true, trim: true },
    courseId: { type: String, trim: true },
    audienceScope: {
      type: String,
      enum: ['all', 'department', 'batch', 'section'],
      default: 'all'
    },
    departmentId: { type: String, trim: true },
    batch: { type: String, trim: true },
    section: { type: String, trim: true },
    date: { type: Date, default: Date.now },
    expiresAt: { type: Date },
  },
  { timestamps: true }
);

export default mongoose.model('Announcement', announcementSchema);
