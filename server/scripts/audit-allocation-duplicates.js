// Non-destructive duplicate-allocation audit. Dry-run by default.
//   npm run audit:allocations
//   ALLOW_DUPLICATE_CLEANUP=1 npm run audit:allocations -- --apply
// --apply only archives redundant APPROVED duplicates (status: Replaced) after
// the unique index has been built; it never deletes allocations or history.
import 'dotenv/config';
import mongoose from 'mongoose';
import TeachingAllocation from '../src/models/TeachingAllocation.js';
import { allocationIdentity } from '../src/services/teachingScope.js';
import Attendance from '../src/models/Attendance.js';
import MarkSheet from '../src/models/MarkSheet.js';

const apply = process.argv.includes('--apply') && process.env.ALLOW_DUPLICATE_CLEANUP === '1';
await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');
const report = [];
try {
  const rows = await TeachingAllocation.find().sort({ createdAt: 1 }).lean();
  const groups = new Map();
  for (const row of rows) {
    const identity = row.identityCore || allocationIdentity(row).identityCore;
    const key = `${row.status}::${identity}`;
    if (!groups.has(key)) groups.set(key, { status: row.status, identity, rows: [] });
    groups.get(key).rows.push(row);
  }
  let archived = 0;
  for (const { status, identity, rows: group } of groups.values()) {
    if (group.length < 2) continue;
    const canonical = group[0];
    for (const duplicate of group.slice(1)) {
      const attendance = await Attendance.countDocuments({ allocationId: String(duplicate._id) });
      const marks = await MarkSheet.countDocuments({ allocationId: String(duplicate._id) });
      report.push({
        allocationId: String(duplicate._id),
        canonicalId: String(canonical._id),
        facultyId: duplicate.facultyId,
        subjectId: duplicate.subjectId,
        department: duplicate.courseId,
        semester: duplicate.semesterId,
        batch: duplicate.batch || '',
        section: duplicate.section || '',
        labGroup: duplicate.labGroup || '',
        status,
        source: duplicate.sourceRequestId ? 'Shared request' : 'Direct',
        createdAt: duplicate.createdAt,
        identity,
        references: `attendance:${attendance}, marks:${marks}`,
        action: status === 'Approved' ? 'Archive redundant approved duplicate' : 'Manual review'
      });
      if (apply && status === 'Approved') {
        await TeachingAllocation.updateOne(
          { _id: duplicate._id, status: 'Approved' },
          { $set: { status: 'Replaced', remark: `Archived by duplicate audit; canonical ${canonical._id}` } }
        );
        archived += 1;
      }
    }
  }
  console.table(report);
  console.log(`${rows.length} allocation(s), ${report.length} duplicate record(s) found.`);
  console.log(apply ? `${archived} redundant approved duplicate(s) archived.` : 'Dry run — nothing changed. Set ALLOW_DUPLICATE_CLEANUP=1 --apply to archive approved duplicates.');
  console.log('Backup with mongodump first. Rollback: restore the dumped collection or set status back to Approved with a documented reason. Historical attendance/marks are never deleted.');
} finally {
  await mongoose.disconnect();
}
