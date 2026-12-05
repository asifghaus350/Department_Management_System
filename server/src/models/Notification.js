import mongoose from 'mongoose';

const notificationSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    audience: {
      type: String,
      enum: ['all', 'admin', 'dean', 'hod', 'faculty', 'student', 'examCell'],
      default: 'all'
    },
    departmentId: { type: String, default: '', trim: true },
    // When set, only this user (rollno / facultyId…) sees the notification.
    recipient: { type: String, default: '', trim: true },
    createdBy: { type: String, trim: true },
    // Optional deep link to the exact record (exam form, admit card, request).
    link: { type: String, trim: true, default: '' },
    recordId: { type: String, trim: true, default: '' },
    reads: [{ user: String, role: String }]
  },
  { timestamps: true }
);

export default mongoose.model('Notification', notificationSchema);
