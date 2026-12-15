// Isolated browser fixture. Never connects to the application's dms database.
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'isolated-browser-sync-only';
const { default: app } = await import('../src/app.js');
const { attachRealtime, closeRealtime } = await import('../src/realtime/index.js');
const { default: Student } = await import('../src/models/Student.js');
const { default: Faculty } = await import('../src/models/Faculty.js');
const { default: Admin } = await import('../src/models/Admin.js');
const { default: Hod } = await import('../src/models/Hod.js');
const { default: Dean } = await import('../src/models/Dean.js');
const { default: School } = await import('../src/models/School.js');
const { default: Course } = await import('../src/models/Course.js');
const { default: Semester } = await import('../src/models/Semester.js');
const { default: Subject } = await import('../src/models/Subject.js');
const { default: TeachingAllocation } = await import('../src/models/TeachingAllocation.js');
const { default: FacultySubject } = await import('../src/models/FacultySubject.js');
const { default: DeanPermission } = await import('../src/models/DeanPermission.js');

const dbName = `dms_sync_browser_${Date.now()}`;
await mongoose.connect(process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017', { dbName });
const password = await bcrypt.hash('sync-test-pass', 4);
await School.create({ schoolId: 'ENG', name: 'Engineering' });
await Course.create({ courseId: 'CS', name: 'Computer Science', schoolId: 'ENG' });
await Semester.create({ semesterId: 'S3', courseId: 'CS', name: 'Semester 3', session: '2026' });
await Subject.create({ subjectId: 'DB', semesterId: 'S3', name: 'Databases', type: 'Theory' });
await Student.create(['A', 'B'].map((section) => ({
  rollno: `SYNC-${section}`, name: `Student ${section}`, password, collegeId: 'MAIN', schoolId: 'ENG',
  courseId: 'CS', semesterId: 'S3', section, session: '2026', enrolmentStatus: 'Active'
})));
await Faculty.create({ facultyId: 'SYNC-F', name: 'Sync Faculty', password, departmentId: 'CS', schoolId: 'ENG' });
await Admin.create({ username: 'sync-admin', name: 'Sync Admin', password });
await Hod.create({ hodId: 'SYNC-H', name: 'Sync HOD', password, departmentId: 'CS', schoolId: 'ENG' });
await Dean.create({ deanId: 'SYNC-D', name: 'Sync Dean', password, schoolId: 'ENG' });
await DeanPermission.create({ schoolId: 'ENG', view: true, review: true, approve: true });
await TeachingAllocation.create({ facultyId: 'SYNC-F', subjectId: 'DB', semesterId: 'S3',
  courseId: 'CS', schoolId: 'ENG', collegeId: 'MAIN', section: 'A', batch: '2026', status: 'Approved' });
await FacultySubject.create({ facultyId: 'SYNC-F', subjectId: 'DB', semesterId: 'S3', courseId: 'CS' });
const dist = fileURLToPath(new URL('../../client/dist/', import.meta.url));
const web = express();
web.use(express.static(dist));
web.get(/^\/(?!api(?:\/|$)|socket\.io(?:\/|$)|uploads(?:\/|$)).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
web.use(app);
const server = web.listen(Number(process.env.SYNC_TEST_PORT || 5107), '0.0.0.0', () => {
  attachRealtime(server);
  console.log(`Isolated sync fixture: http://localhost:${server.address().port}; database ${dbName}`);
});
async function stop() {
  await closeRealtime();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
