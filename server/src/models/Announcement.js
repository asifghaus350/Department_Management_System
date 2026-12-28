import mongoose from 'mongoose';

const attachmentSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true },
    file: { type: String, trim: true },
    size: { type: Number, default: 0 }
  },
  { _id: false }
);

// Published notice. Targeted by school / department / programme / batch /
// section / subject. Students only ever see published, unexpired notices.
const announcementSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    title: { type: String, trim: true },
    content: { type: String, required: true, trim: true },
    courseId: { type: String, trim: true }, // programme
    audienceScope: {
      type: String,
      enum: ['all', 'school', 'department', 'programme', 'batch', 'section', 'subject', 'staff'],
      default: 'all'
    },
    schoolId: { type: String, trim: true, default: '' },
    departmentId: { type: String, trim: true, default: '' },
    programmeId: { type: String, trim: true, default: '' },
    batch: { type: String, trim: true, default: '' },
    section: { type: String, trim: true, default: '' },
    subjectId: { type: String, trim: true, default: '' },
    sender: { type: String, trim: true, default: '' },
    publishDate: { type: Date, default: null },
    published: { type: Boolean, default: true },
    date: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: null },
    attachments: { type: [attachmentSchema], default: [] }
  },
  { timestamps: true }
);

export default mongoose.model('Announcement', announcementSchema);
