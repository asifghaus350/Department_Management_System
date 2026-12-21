import mongoose from 'mongoose';

const roomSchema = new mongoose.Schema(
  {
    collegeId: { type: String, trim: true, default: 'MAIN' },
    schoolId: { type: String, trim: true, default: '' },
    departmentId: { type: String, trim: true, default: '' },
    roomNo: { type: String, required: true, trim: true },
    name: { type: String, trim: true, default: '' },
    type: { type: String, enum: ['Classroom', 'Lab', 'Seminar Hall'], default: 'Classroom' },
    building: { type: String, trim: true, default: '' },
    floor: { type: String, trim: true, default: '' },
    capacity: { type: Number, default: 0 },
    facilities: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['Active', 'Archived'], default: 'Active' },
    // Room maintenance blocks new bookings for the affected period.
    maintenance: { type: Boolean, default: false },
    maintenanceUntil: { type: Date, default: null },
    maintenanceNote: { type: String, trim: true, default: '' },
    createdBy: { type: String, trim: true, default: '' },
    archivedBy: { type: String, trim: true, default: '' },
    archivedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

roomSchema.index({ collegeId: 1, roomNo: 1 }, { unique: true });

export default mongoose.model('AcademicRoom', roomSchema);
