import mongoose from 'mongoose';

const hodSchema = new mongoose.Schema(
  {
    hodId: { type: String, required: true, unique: true, trim: true },
    password: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    dob: { type: Date },
    departmentId: { type: String, required: true, trim: true },
    schoolId: { type: String, trim: true },
    qualification: { type: String, trim: true },
    address: { type: String, trim: true },
    photo: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('Hod', hodSchema);
