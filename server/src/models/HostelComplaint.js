import mongoose from 'mongoose';

const hostelComplaintSchema = new mongoose.Schema(
  {
    rollno: { type: String, required: true, trim: true },
    studentName: { type: String, trim: true },
    roomNo: { type: String, trim: true },
    type: { type: String, enum: ['Electrical', 'Plumbing', 'Cleanliness', 'Other'], default: 'Other' },
    description: { type: String, required: true, trim: true },
    status: { type: String, enum: ['Open', 'Resolved'], default: 'Open' },
    remark: { type: String, trim: true }
  },
  { timestamps: true }
);

export default mongoose.model('HostelComplaint', hostelComplaintSchema);
