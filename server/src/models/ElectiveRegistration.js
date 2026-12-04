import mongoose from 'mongoose';

// A student's choice of elective. Approved choices become part of the
// student's subject list; pending ones are shown separately.
const electiveRegistrationSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    courseId: { type: String, trim: true },
    semesterId: { type: String, required: true, trim: true },
    subjectId: { type: String, required: true, trim: true },
    electiveGroup: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    remark: { type: String, trim: true, default: '' },
    reviewedBy: { type: String, trim: true, default: '' },
    reviewedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

electiveRegistrationSchema.index({ rollno: 1, subjectId: 1 }, { unique: true });
electiveRegistrationSchema.index({ semesterId: 1, status: 1 });

export default mongoose.model('ElectiveRegistration', electiveRegistrationSchema);
