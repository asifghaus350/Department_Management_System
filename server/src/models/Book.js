import mongoose from 'mongoose';

const bookSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    author: { type: String, trim: true },
    isbn: { type: String, trim: true },
    category: { type: String, trim: true },
    publisher: { type: String, trim: true },
    year: { type: String, trim: true },
    rack: { type: String, trim: true },
    copies: { type: Number, default: 1, min: 0 },
    available: { type: Number, default: 1, min: 0 }
  },
  { timestamps: true }
);

bookSchema.index({ title: 1, author: 1 });

export default mongoose.model('Book', bookSchema);
