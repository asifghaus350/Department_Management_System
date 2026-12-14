// Read-only review of marksheets for potential section/allocation inconsistencies.
// Never modifies marks. Dry run is the only mode.
//   npm run review:marks-scope
import 'dotenv/config';
import mongoose from 'mongoose';
import MarkSheet from '../src/models/MarkSheet.js';
import TeachingAllocation from '../src/models/TeachingAllocation.js';
import Student from '../src/models/Student.js';

await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');
const rows = [];
try {
  const [sheets, allocations, students] = await Promise.all([
    MarkSheet.find().lean(), TeachingAllocation.find().lean(),
    Student.find().select('rollno section labGroup semesterId courseId -_id').lean()
  ]);
  const studentMap = Object.fromEntries(students.map((s) => [s.rollno, s]));
  for (const sheet of sheets) {
    const allocation = allocations.find((a) => String(a._id) === String(sheet.allocationId || ''));
    const rollnos = (sheet.entries || []).map((e) => e.rollno);
    const wrongSection = rollnos.filter((r) => {
      const student = studentMap[r];
      if (!student) return true;
      if (sheet.section && student.section !== sheet.section) return true;
      if (sheet.labGroup && student.labGroup !== sheet.labGroup) return true;
      return false;
    });
    rows.push({
      facultyId: sheet.facultyId || sheet.updatedBy || '',
      subjectId: sheet.subjectId,
      semester: sheet.semesterId || '',
      recordedSection: sheet.section || '(none)',
      authorizedSection: allocation?.section || '(no allocation reference)',
      labGroup: sheet.labGroup || '',
      entries: rollnos.length,
      status: sheet.status,
      inconsistency: wrongSection.length
        ? `${wrongSection.length} student(s) outside the recorded section/lab scope: ${wrongSection.join(', ')}`
        : (allocation ? 'None' : 'No allocation reference — review historical context')
    });
  }
  console.table(rows);
  console.log(`${rows.length} marksheet(s) reviewed. This script is read-only; no marks or results were changed.`);
  console.log('Back up with mongodump before any manual correction; ambiguous records need an authorized reviewer.');
} finally {
  await mongoose.disconnect();
}
