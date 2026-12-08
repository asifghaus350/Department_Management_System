import mongoose from 'mongoose';

// One profile per college. The college id is also carried in the admin JWT
// (Admin.collegeId), so all setup records below can be scoped to it.
const collegeProfileSchema = new mongoose.Schema(
  {
    collegeId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    code: { type: String, trim: true },
    affiliation: { type: String, trim: true, default: '' },
    address: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, lowercase: true, default: '' },
    website: { type: String, trim: true, default: '' },
    logo: { type: String, trim: true, default: '' },
    establishedYear: { type: Number, default: null },
    settings: {
      defaultTerm: { type: String, trim: true, default: '' },
      attendanceThreshold: { type: Number, default: 75 }
    },
    createdBy: { type: String, trim: true, default: '' },
    updatedBy: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

export default mongoose.model('CollegeProfile', collegeProfileSchema);
