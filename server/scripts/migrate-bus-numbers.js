// One-time change: bus numbers become unique per college instead of across
// all colleges, so two colleges can both run "BUS-01".
//  1. Buses saved before colleges existed (collegeId empty, null or missing)
//     are marked MAIN, as every query already treats them.
//  2. If a college would then have the same bus number twice, nothing more is
//     changed: the duplicates are listed for the office to resolve first.
//  3. The old global busNo_1 index is dropped and the per-college index built.
// Safe to run again. Reads MONGO_URI (default mongodb://127.0.0.1:27017/dms).
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Bus from '../src/models/Bus.js';

dotenv.config();
await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');

const legacy = await Bus.collection.updateMany(
  { $or: [{ collegeId: { $exists: false } }, { collegeId: null }, { collegeId: '' }] },
  { $set: { collegeId: 'MAIN' } }
);
const duplicates = await Bus.collection.aggregate([
  { $group: { _id: { collegeId: '$collegeId', busNo: '$busNo' }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } }
]).toArray();

if (duplicates.length) {
  console.error('Duplicate bus numbers within a college; resolve these and run again:');
  for (const d of duplicates) console.error(`  ${d._id.collegeId} ${d._id.busNo} (${d.count} buses)`);
  process.exitCode = 1;
} else {
  const indexes = await Bus.collection.indexes();
  if (indexes.some((index) => index.name === 'busNo_1')) await Bus.collection.dropIndex('busNo_1');
  await Bus.syncIndexes();
  console.log(`Legacy buses marked MAIN: ${legacy.modifiedCount}. Bus numbers are now unique per college.`);
}
await mongoose.disconnect();
