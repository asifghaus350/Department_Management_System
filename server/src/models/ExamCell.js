import mongoose from 'mongoose';

// Authorised examination staff. They own registration review, schedule
// publication and admit-card issue/reissue. Admin may also perform these acts.
const examCellSchema = new mongoose.Schema(
  {
    examCellId: { type: String, required: true, trim: true, unique: true },
    password: { type: String, required: true },
    name: { type: String, trim: true, default: '' },
    email: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
    departmentId: { type: String, trim: true, default: '' },
    collegeId: { type: String, trim: true, default: 'MAIN' },
    active: { type: Boolean, default: true },
    accountStatus: { type: String, enum: ['Active', 'Suspended', 'Inactive'], default: 'Active' },
    activatedAt: { type: Date, default: Date.now },
    createdBy: { type: String, trim: true, default: '' },
    passwordChanged: { type: Boolean, default: false }
  },
  { timestamps: true }
);

export default mongoose.model('ExamCell', examCellSchema);