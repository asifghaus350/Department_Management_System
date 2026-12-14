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
    schoolId: { type: String, trim: true, default: '' },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    fileName: { type: String, trim: true },
    kind: { type: String, enum: ['Notes', 'Syllabus', 'Link', 'Reference', 'File'], default: 'Notes' },
    linkUrl: { type: String, trim: true, default: '' },
    section: { type: String, trim: true, default: '' },
    published: { type: Boolean, default: true },
    fileUrl: { type: String, trim: true, default: '' },
    fileSize: { type: Number, default: 0 },
    // Explicit, immutable-at-publication audience. Visibility never expands
    // when a faculty allocation changes later.
    audience: {
      scopeType: { type: String, enum: ['allocation', 'department', 'school', 'institution', 'general'], default: 'allocation' },
      sections: { type: [String], default: [] },
      labGroups: { type: [String], default: [] },
      rollnos: { type: [String], default: [] },
      courseIds: { type: [String], default: [] },
      batches: { type: [String], default: [] },
      semesterIds: { type: [String], default: [] },
      source: { type: String, trim: true, default: '' },
      resolvedAt: { type: Date, default: null }
    },
    allocationIds: { type: [String], default: [] },
    publishedAt: { type: Date, default: null },
    notificationSent: { type: Boolean, default: false },
    archived: { type: Boolean, default: false },
    updatedBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

studyMaterialSchema.index({ facultyId: 1, createdAt: -1 });
studyMaterialSchema.index({ semesterId: 1, subjectId: 1 });

export default mongoose.model('StudyMaterial', studyMaterialSchema);
