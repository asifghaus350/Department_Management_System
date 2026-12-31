import mongoose from 'mongoose';

// One immutable published version per semester. Result screen, PDF and reports
// all read from the same snapshot. Supports internal + external marks combination.
const resultPublicationSchema = new mongoose.Schema(
  {
    semesterId: { type: String, required: true, unique: true, trim: true },
    batchId: { type: String, trim: true, default: '' },
    programmeApprovalId: { type: String, trim: true, default: '' },
    syllabusVersion: { type: String, trim: true, default: '' },
    version: { type: Number, default: 1 },
    scope: { type: String, enum: ['internal', 'final'], default: 'internal' },
    published: { type: Boolean, default: true },
    sessionId: { type: String, default: '' },
    schemeSnapshot: mongoose.Schema.Types.Mixed,
    // Prior snapshots are appended atomically with replacement of the effective version.
    revisions: { type: [mongoose.Schema.Types.Mixed], default: [] },
    publishedBy: { type: String, trim: true },
    publishedAt: { type: Date, default: Date.now },
    // Per-student published rows — the single source of truth for the result
    // screen, PDF and reports. Read by myResults via 'rows.rollno'.
    rows: [{
      _id: false,
      rollno: String,
      name: String,
      subjectId: String,
      subjectName: String,
      credits: Number,
      points: Number,
      type: { type: String },
      marks: Number,
      max: Number,
      percentage: Number,
      grade: String,
      passed: Boolean,
      absent: Boolean,
      status: String,
      // Internal / external / final breakdown (new scheme)
      internalTotal: Number,
      externalMarks: Number,
      totalMarks: Number,
      maxMarks: Number,
      parts: [{ _id: false, key: String, name: String, max: Number, score: Number }],
      // Set when the row was kept from an earlier version because the student
      // was not in the semester when this version was built (X1).
      carriedFromVersion: Number
    }],
    reason: { type: String, trim: true },
    // Internal marks snapshot (components + per-student totals)
    internalSnapshot: {
      type: Map,
      of: {
        totalInternal: { type: Number, default: 0 },
        maxInternal: { type: Number, default: 0 },
        components: { type: Map, of: Number, default: new Map() }
      },
      default: new Map()
    },
    // External marks per student (entered by Exam Cell or imported)
    externalMarks: {
      type: Map,
      of: {
        marks: { type: Number, default: 0 },
        max: { type: Number, default: 100 },
        status: { type: String, enum: ['Pending', 'Entered', 'Imported'], default: 'Pending' }
      },
      default: new Map()
    },
    // Per-student final total (internal + external)
    finalTotals: {
      type: Map,
      of: {
        total: { type: Number, default: 0 },
        percentage: { type: Number, default: 0 },
        grade: { type: String, default: '' }
      },
      default: new Map()
    },
    // Revision tracking
    previousVersion: { type: Number },
    revisedAt: { type: Date, default: null },
    revisionReason: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

export default mongoose.model('ResultPublication', resultPublicationSchema);
