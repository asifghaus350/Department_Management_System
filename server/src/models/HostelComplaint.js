import mongoose from 'mongoose';

const hostelComplaintSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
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
