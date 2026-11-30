import mongoose from 'mongoose';

const adminSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, trim: true },
    password: { type: String, required: true },
    name: { type: String, default: 'Administrator' },
    phone: { type: String, trim: true },
    photo: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('Admin', adminSchema);
