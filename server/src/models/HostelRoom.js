import mongoose from 'mongoose';

const hostelRoomSchema = new mongoose.Schema(
  {
    // Owning college. Records written before this field existed have none
    // and count as MAIN (collegeIdQuery matches '', null and missing).
    collegeId: { type: String, trim: true, default: 'MAIN', index: true },
    roomNo: { type: String, required: true, unique: true, trim: true },
    hostelName: { type: String, enum: ['Boys Hostel', 'Girls Hostel'], default: 'Boys Hostel' },
    capacity: { type: Number, default: 2, min: 1 },
    occupants: [{ type: String, trim: true }],
    feePerMonth: { type: Number, default: 0 },
    status: { type: String, enum: ['Available', 'Full', 'Maintenance'], default: 'Available' }
  },
  { timestamps: true }
);

export default mongoose.model('HostelRoom', hostelRoomSchema);
