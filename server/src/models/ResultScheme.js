import mongoose from 'mongoose';

// How marks are split for a semester (e.g. Internal 20 + Mid 30 + End 50) and whether results are public.
const resultSchemeSchema = new mongoose.Schema(
  {
    semesterId: { type: String, required: true, unique: true, trim: true },
    components: [
      {
        _id: false,
        key: { type: String, required: true, trim: true },
        name: { type: String, required: true, trim: true },
        max: { type: Number, required: true, min: 1 }
      }
    ],
    passPercent: { type: Number, min: 0, max: 100, default: 40 },
    published: { type: Boolean, default: false },
    publishedAt: { type: Date, default: null },
    internalPublished: { type: Boolean, default: false },
    internalPublishedAt: { type: Date, default: null },
    marksDeadline: { type: Date, default: null },
    marksWindowClosed: { type: Boolean, default: false }
  },
  { timestamps: true }
);

export default mongoose.model('ResultScheme', resultSchemeSchema);
