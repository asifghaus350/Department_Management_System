import dotenv from 'dotenv';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import School from '../src/models/School.js';
import Course from '../src/models/Course.js';
import Hod from '../src/models/Hod.js';
import Dean from '../src/models/Dean.js';
import Faculty from '../src/models/Faculty.js';
import Student from '../src/models/Student.js';
import DeanPermission from '../src/models/DeanPermission.js';

dotenv.config();
await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');

const school = await School.findOneAndUpdate(
  { schoolId: 'ENG' },
  { $set: { schoolId: 'ENG', name: 'School of Engineering', code: 'ENG', currentTerm: '2026-27', deanId: 'DN1' } },
  { upsert: true, new: true }
);

// Map existing departments to the school. Add more codes here as the college grows.
const engineeringDepartments = ['CS', 'EC', 'MECH'];
for (const courseId of engineeringDepartments) {
  const names = { CS: 'Computer Science & Engineering', EC: 'Electronics & Communication', MECH: 'Mechanical Engineering' };
  await Course.updateOne(
    { courseId },
    { $set: { courseId, name: names[courseId] || courseId, courseType: 'B.Tech', schoolId: school.schoolId } },
    { upsert: true }
  );
}

await Dean.updateOne({ deanId: 'DN1' }, { $set: { schoolId: school.schoolId } });
await Hod.updateMany({ departmentId: { $in: engineeringDepartments } }, { $set: { schoolId: school.schoolId } });
await Faculty.updateMany({ departmentId: { $in: engineeringDepartments } }, { $set: { schoolId: school.schoolId } });
await Student.updateMany({ courseId: { $in: engineeringDepartments } }, { $set: { schoolId: school.schoolId } });

await DeanPermission.findOneAndUpdate(
  { schoolId: school.schoolId },
  {
    $set: {
      view: true, review: true, approve: true, forward: true,
      publish: true, export: true, resultApprovalRequired: true
    }
  },
  { upsert: true, new: true }
);

// A second school/Dean for access-boundary tests.
const otherSchool = await School.findOneAndUpdate(
  { schoolId: 'SCI' },
  { $set: { schoolId: 'SCI', name: 'School of Sciences', code: 'SCI', currentTerm: '2026-27', deanId: 'DN2' } },
  { upsert: true, new: true }
);
if (!(await Dean.exists({ deanId: 'DN2' }))) {
  await Dean.create({
    deanId: 'DN2', password: await bcrypt.hash('dean123', 10),
    name: 'Dr. Naseer Ahmad', schoolId: otherSchool.schoolId, email: 'dean.sciences@manuu.edu.in'
  });
}
await DeanPermission.findOneAndUpdate(
  { schoolId: otherSchool.schoolId },
  { $set: { view: true, review: true, approve: true, forward: true, publish: true, export: true } },
  { upsert: true, new: true }
);

console.log('School mapping ready:', {
  school: school.schoolId,
  departments: await Course.countDocuments({ schoolId: school.schoolId }),
  hods: await Hod.countDocuments({ schoolId: school.schoolId }),
  otherSchool: otherSchool.schoolId
});
await mongoose.disconnect();
