// One-time fix: slots created by the admin before the publish step existed are
// "Approved" but have no publishedAt, so students and faculty would not see them.
// Marks those slots as published. Pending / rejected slots are left alone.
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Timetable from '../src/models/Timetable.js';

dotenv.config();
await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');

const result = await Timetable.updateMany(
  { status: 'Approved', $or: [{ publishedAt: null }, { publishedAt: { $exists: false } }] },
  [{ $set: { publishedAt: { $ifNull: ['$approvedAt', '$createdAt'] }, publishedBy: { $ifNull: ['$approvedBy', 'migration'] } } }]
);
console.log(`Published ${result.modifiedCount} approved timetable slot(s).`);
await mongoose.disconnect();
