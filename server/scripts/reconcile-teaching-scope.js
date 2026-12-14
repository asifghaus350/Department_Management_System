// Safe, repeatable reconciliation between SharedFacultyRequest / TeachingAllocation
// / FacultySubject. Dry run by default; --apply only creates missing FacultySubject
// rows for currently effective approved allocations. No records are deleted.
//   node scripts/reconcile-teaching-scope.js
//   node scripts/reconcile-teaching-scope.js --apply
import 'dotenv/config';
import mongoose from 'mongoose';
import TeachingAllocation from '../src/models/TeachingAllocation.js';
import FacultySubject from '../src/models/FacultySubject.js';
import SharedFacultyRequest from '../src/models/SharedFacultyRequest.js';
import { syncFacultySubject } from '../src/services/teachingScope.js';

const apply = process.argv.includes('--apply');
await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');
const rows = [];
try {
  const [allocations, requests, subjects] = await Promise.all([
    TeachingAllocation.find().lean(),
    SharedFacultyRequest.find().lean(),
    FacultySubject.find().lean()
  ]);
  const now = Date.now();
  const effective = allocations.filter((a) => a.status === 'Approved'
    && (!a.startDate || new Date(a.startDate) <= now)
    && (!a.endDate || new Date(a.endDate) >= now));
  const subjectSet = new Set(subjects.map((s) => `${s.facultyId}|${s.subjectId}`));
  for (const allocation of allocations) {
    const request = requests.find((r) => String(r._id) === String(allocation.sourceRequestId || ''));
    const synced = subjectSet.has(`${allocation.facultyId}|${allocation.subjectId}`);
    rows.push({
      facultyId: allocation.facultyId,
      facultyName: allocation.facultyName || '',
      subjectId: allocation.subjectId,
      subjectName: allocation.subjectName || '',
      department: allocation.courseId || '',
      semester: allocation.semesterId || '',
      section: allocation.section || '',
      labGroup: allocation.labGroup || '',
      allocationId: String(allocation._id),
      sharedRequestId: request?.requestId || '',
      approvalStatus: allocation.status,
      facultySubjectStatus: synced ? 'Present' : 'Missing',
      inconsistency: !effective.some((a) => String(a._id) === String(allocation._id))
        ? 'Not currently effective'
        : (!synced ? 'Approved allocation missing FacultySubject sync' : 'None')
    });
    if (apply && effective.some((a) => String(a._id) === String(allocation._id)) && !synced) {
      await syncFacultySubject(allocation);
    }
  }
  for (const request of requests.filter((r) => r.status === 'Approved' && !r.allocationId)) {
    rows.push({
      facultyId: request.proposedFacultyId || '', facultyName: request.proposedFacultyName || '',
      subjectId: request.subjectId, subjectName: request.subjectName || '',
      department: request.fromDepartment, semester: request.semesterId, section: request.section || '',
      labGroup: '', allocationId: '', sharedRequestId: request.requestId, approvalStatus: 'Approved request',
      facultySubjectStatus: 'N/A', inconsistency: 'Approved request without TeachingAllocation — manual review'
    });
  }
  console.table(rows);
  console.log(`${rows.length} record(s) reviewed. ${apply ? 'Missing FacultySubject rows created.' : 'Dry run — nothing changed.'}`);
  console.log('Nothing was deleted; marks, attendance and published results are untouched. Ambiguous records need authorized review.');
} finally {
  await mongoose.disconnect();
}
