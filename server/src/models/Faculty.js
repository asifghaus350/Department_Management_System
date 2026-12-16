import mongoose from 'mongoose';

const facultySchema = new mongoose.Schema(
  {
    facultyId: { type: String, required: true, unique: true, trim: true },
    password: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    dob: { type: Date },
    departmentId: { type: String, trim: true },
    schoolId: { type: String, trim: true },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    qualification: { type: String, trim: true },
    address: { type: String, trim: true },
    researchInterest: { type: String, trim: true },
    alternateEmail: { type: String, trim: true, lowercase: true },
    emergencyContactName: { type: String, trim: true },
    emergencyContactPhone: { type: String, trim: true },
    photo: { type: String, trim: true },
    officeHours: { type: String, trim: true },
    cabin: { type: String, trim: true },
    accountStatus: { type: String, enum: ['Active', 'Suspended', 'Inactive'], default: 'Active' },
    activatedAt: { type: Date, default: Date.now },
    createdBy: { type: String, trim: true, default: '' },
    passwordChanged: { type: Boolean, default: false }
  },
  { timestamps: true }
);

export default mongoose.model('Faculty', facultySchema);
