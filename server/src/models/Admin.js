import mongoose from 'mongoose';

const adminSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, unique: true, trim: true },
    password: { type: String, required: true },
    name: { type: String, default: 'Administrator' },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    collegeName: { type: String, trim: true, default: 'College' },
    accountStatus: { type: String, enum: ['Active', 'Suspended', 'Inactive'], default: 'Active' },
    activatedAt: { type: Date, default: Date.now },
    createdBy: { type: String, trim: true, default: '' },
    passwordChanged: { type: Boolean, default: false },
    phone: { type: String, trim: true },
    photo: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('Admin', adminSchema);