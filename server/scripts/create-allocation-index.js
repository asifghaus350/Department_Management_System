// Builds the partial unique index that prevents duplicate effective allocations.
// Run ONLY after `npm run audit:allocations` reports no approved duplicates.
//   npm run migrate:allocation-index
// Backs up first with mongodump; rollback = drop this index / restore dump.
import 'dotenv/config';
import mongoose from 'mongoose';
import TeachingAllocation from '../src/models/TeachingAllocation.js';
import Faculty from '../src/models/Faculty.js';
import { allocationIdentity } from '../src/services/teachingScope.js';

await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');
try {
  // Legacy documents predate Issue 06 and have an empty identityCore. Backfill
  // them first, otherwise every legacy Approved row collides on ''.
  const facultyCache = new Map();
  const rows = await TeachingAllocation.find().lean();
  let backfilled = 0;
  for (const row of rows) {
    if (row.identityCore) continue;
    if (!facultyCache.has(row.facultyId)) {
      const faculty = await Faculty.findOne({ facultyId: row.facultyId })
        .select('collegeId schoolId departmentId -_id').lean();
      facultyCache.set(row.facultyId, faculty || {});
    }
    const identity = allocationIdentity(row, facultyCache.get(row.facultyId));
    await TeachingAllocation.updateOne(
      { _id: row._id },
      { $set: {
        identityCore: identity.identityCore,
        identityKey: identity.identityKey,
        academicYear: identity.academicYear,
        teachingComponent: identity.teachingComponent,
        effectiveFrom: identity.effectiveFrom
      } }
    );
    backfilled += 1;
  }

  // Refuse to build the index while approved duplicates still exist.
  const groups = new Map();
  for (const row of await TeachingAllocation.find({ status: 'Approved' }).lean()) {
    const key = `${row.collegeId || 'MAIN'}::${row.identityCore}`;
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  const conflicts = [...groups].filter(([, count]) => count > 1);
  if (conflicts.length) {
    throw new Error(
      `Cannot build the unique index: ${conflicts.length} approved duplicate identity core(s) remain. `
      + 'Run `npm run audit:allocations` and resolve them first.'
    );
  }

  await TeachingAllocation.syncIndexes();
  const indexes = await TeachingAllocation.collection.indexes();
  console.log(`Backfilled normalized identity on ${backfilled} legacy allocation(s).`);
  console.log('TeachingAllocation indexes:', indexes.map((i) => ({
    name: i.name, unique: Boolean(i.unique), partial: Boolean(i.partialFilterExpression)
  })));
  console.log('Index ready. Duplicate approved allocations are now blocked atomically.');
  console.log('Rollback: drop the allocation_identity unique index or restore your mongodump.');
} finally {
  await mongoose.disconnect();
}
