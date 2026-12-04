import mongoose from 'mongoose';

const studyMaterialSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    subjectId: { type: String, trim: true },
    subjectName: { type: String, trim: true },
    facultyId: { type: String, required: true, trim: true },
    facultyName: { type: String, trim: true },
    semesterId: { type: String, trim: true },
    courseId: { type: String, trim: true },
    fileName: { type: String, trim: true },
    kind: { type: String, enum: ['Notes', 'Syllabus', 'Link', 'Reference', 'File'], default: 'Notes' },
    linkUrl: { type: String, trim: true, default: '' },
    section: { type: String, trim: true, default: '' },
    published: { type: Boolean, default: true },
    fileUrl: { type: String, trim: true, default: '' },
    fileSize: { type: Number, default: 0 }
  },
  { timestamps: true }
);

studyMaterialSchema.index({ facultyId: 1, createdAt: -1 });
studyMaterialSchema.index({ semesterId: 1, subjectId: 1 });

export default mongoose.model('StudyMaterial', studyMaterialSchema);
