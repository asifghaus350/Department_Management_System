// Creates the dummy students used by the acceptance scenarios. Idempotent and
// non-destructive: existing records are never deleted, only upserted.
//   npm run seed:acceptance
import 'dotenv/config';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Student from '../src/models/Student.js';
import Course from '../src/models/Course.js';
import Semester from '../src/models/Semester.js';
import Admin from '../src/models/Admin.js';
import Hod from '../src/models/Hod.js';
import Faculty from '../src/models/Faculty.js';
import ExamCell from '../src/models/ExamCell.js';
import FeeStructure from '../src/models/FeeStructure.js';
import ResultScheme from '../src/models/ResultScheme.js';

const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms';
const password = await bcrypt.hash('demo123', 4);
const courseId = 'CSE';
const semesterId = 'CSE-S3';

await mongoose.connect(uri);
try {
  await Course.updateOne(
    { courseId },
    { $setOnInsert: { courseId, name: 'Computer Science', courseType: 'B.Tech' } },
    { upsert: true }
  );
  await Semester.updateOne(
    { semesterId },
    { $setOnInsert: { semesterId, name: 'Semester 3', courseId, session: '2026-27' } },
    { upsert: true }
  );
  await Semester.updateOne(
    { semesterId: 'CSE-S4' },
    { $setOnInsert: { semesterId: 'CSE-S4', name: 'Semester 4', courseId, session: '2026-27' } },
    { upsert: true }
  );

  const students = [
    ...Array.from({ length: 10 }, (_, i) => ({
      rollno: `DEMO-A${i + 1}`,
      name: i === 0 ? 'Demo Arjun' : `Demo Student A${i + 1}`,
      section: 'A',
      labGroup: i === 1 ? 'A2' : 'A1'
    })),
    { rollno: 'DEMO-B1', name: 'Demo Bina', section: 'B', labGroup: 'B2' },
    { rollno: 'DEMO-B2', name: 'Demo Bobby', section: 'B', labGroup: 'B1' }
  ];
  for (const student of students) {
    await Student.updateOne(
      { rollno: student.rollno },
      {
        $setOnInsert: {
          ...student,
          password,
          courseId,
          semesterId,
          enrol: `ENR-${student.rollno}`,
          enrolledOn: new Date(Date.now() - 60 * 864e5),
          enrolmentStatus: 'Active'
        }
      },
      { upsert: true }
    );
  }

  await Admin.updateOne({ username: 'admin' }, { $setOnInsert: { username: 'admin', name: 'Admin', password } }, { upsert: true });
  await Hod.updateOne({ hodId: 'HD-DEMO' }, { $setOnInsert: { hodId: 'HD-DEMO', name: 'Dr. Rao', password, departmentId: courseId } }, { upsert: true });
  await Faculty.updateOne({ facultyId: 'FT-DEMO-KHAN' }, { $setOnInsert: { facultyId: 'FT-DEMO-KHAN', name: 'Prof. Khan', password, departmentId: courseId } }, { upsert: true });
  await ExamCell.updateOne({ examCellId: 'EC-DEMO' }, { $setOnInsert: { examCellId: 'EC-DEMO', name: 'Exam Officer', password } }, { upsert: true });
  await FeeStructure.updateOne(
    { semesterId },
    {
      $setOnInsert: {
        courseId, semesterId, session: '2026-27',
        heads: [{ name: 'Tuition', category: 'Tuition', amount: 10000 }],
        allowPartial: true, dueDate: new Date(Date.now() + 30 * 864e5), lateFinePerDay: 0
      }
    },
    { upsert: true }
  );
  await ResultScheme.updateOne(
    { semesterId },
    {
      $setOnInsert: {
        semesterId, passPercent: 40, published: false,
        components: [{ key: 'internal', name: 'Internal', max: 30 }, { key: 'external', name: 'External', max: 70 }]
      }
    },
    { upsert: true }
  );

  console.log('Demo students ready (password demo123):');
  console.log('  Section A / lab A1 : DEMO-A1 (target student), DEMO-A3 … DEMO-A10');
  console.log('  Section A / lab A2 : DEMO-A2 (A2 lab student)');
  console.log('  Section B         : DEMO-B1, DEMO-B2');
  console.log('Staff: admin / admin, HD-DEMO / demo123 (HOD), FT-DEMO-KHAN / demo123 (faculty), EC-DEMO / demo123 (exam cell)');
} finally {
  await mongoose.disconnect();
}
