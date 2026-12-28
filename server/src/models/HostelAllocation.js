import mongoose from 'mongoose';

const hostelAllocationSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    rollno: { type: String, required: true, trim: true },
    studentName: { type: String, trim: true },
    roomNo: { type: String, required: true, trim: true },
    hostelName: { type: String, trim: true },
    bedNo: { type: String, trim: true },
    checkIn: { type: Date, default: Date.now },
    checkOut: { type: Date },
    status: { type: String, enum: ['Active', 'Left'], default: 'Active' }
  },
  { timestamps: true }
);

hostelAllocationSchema.index({ rollno: 1, status: 1 });

export default mongoose.model('HostelAllocation', hostelAllocationSchema);
