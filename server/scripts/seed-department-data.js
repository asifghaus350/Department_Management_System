// Bulk demo data: 50 students + 6 faculty + full subject catalogue for every
// department. Idempotent and non-destructive (upserts only, never deletes).
//   npm run seed:departments
//   PASSWORD=dept123 INCLUDE_SCHOOL=0  (defaults below)
import 'dotenv/config';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Course from '../src/models/Course.js';
import Semester from '../src/models/Semester.js';
import Student from '../src/models/Student.js';
import Faculty from '../src/models/Faculty.js';
import FacultySubject from '../src/models/FacultySubject.js';
import Subject from '../src/models/Subject.js';
import ProgrammeApproval from '../src/models/ProgrammeApproval.js';
import Batch from '../src/models/Batch.js';
import AcademicSection from '../src/models/AcademicSection.js';
import LabGroup from '../src/models/LabGroup.js';

const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms';
const password = await bcrypt.hash(process.env.PASSWORD || 'dept123', 4);
const includeSchool = process.env.INCLUDE_SCHOOL === '1';
const BATCH = '2025-29';
const TERM = '2026-27';
const SYLLABUS = '2026';
const passwordPlain = process.env.PASSWORD || 'dept123';

const SUBJECT_TEMPLATE = [
  { suffix: '01TH', label: 'Mathematics', type: 'Theory', credits: 4 },
  { suffix: '02TH', label: 'Core Theory', type: 'Theory', credits: 4 },
  { suffix: '03LB', label: 'Core Lab', type: 'Lab', credits: 2 },
  { suffix: '04TH', label: 'Communication', type: 'Theory', credits: 2 },
  { suffix: '05EL', label: 'Elective', type: 'Elective', credits: 3 },
  { suffix: '06PJ', label: 'Project / Seminar', type: 'Project', credits: 2 }
];
const SECTIONS = ['A', 'B', 'C'];
const LAB_GROUPS = ['A1', 'A2', 'B1', 'B2'];

await mongoose.connect(uri);
const summary = [];
try {
  const courseQuery = includeSchool ? {} : { courseType: { $ne: 'School' } };
  const courses = await Course.find(courseQuery).sort({ courseId: 1 }).lean();
  if (!courses.length) throw new Error('No departments found — run npm run seed first');

  for (const course of courses) {
    const dept = course.courseId;
    const batchId = `${dept}-${BATCH}`;
    const schoolId = course.schoolId || '';

    // Approved programme + batch for this department (feature 2 setup).
    await ProgrammeApproval.updateOne(
      { collegeId: 'MAIN', departmentId: dept, code: `BTECH-${dept}`, syllabusVersion: SYLLABUS },
      {
        $setOnInsert: {
          collegeId: 'MAIN', schoolId, departmentId: dept,
          code: `BTECH-${dept}`, name: course.name, degreeType: course.courseType || 'B.Tech',
          syllabusVersion: SYLLABUS, effectiveTerm: TERM, status: 'Approved',
          approvedBy: 'College Admin', approvedAt: new Date(), createdBy: 'seed-departments'
        }
      },
      { upsert: true }
    );
    const approval = await ProgrammeApproval.findOne({
      collegeId: 'MAIN', departmentId: dept, code: `BTECH-${dept}`, syllabusVersion: SYLLABUS
    }).select('_id -_id').lean();

    await Batch.updateOne(
      { batchId },
      {
        $setOnInsert: {
          collegeId: 'MAIN', schoolId, departmentId: dept,
          programmeApprovalId: String(approval._id), batchId,
          startYear: 2025, endYear: 2029, sections: SECTIONS, labGroups: LAB_GROUPS,
          status: 'Active', createdBy: 'seed-departments'
        }
      },
      { upsert: true }
    );
    for (const code of SECTIONS) {
      await AcademicSection.updateOne(
        { collegeId: 'MAIN', batchId, code },
        { $setOnInsert: { schoolId, departmentId: dept, code, name: `Section ${code}`, status: 'Active', createdBy: 'seed-departments' } },
        { upsert: true }
      );
    }
    for (const code of LAB_GROUPS) {
      await LabGroup.updateOne(
        { collegeId: 'MAIN', batchId, code },
        { $setOnInsert: { schoolId, departmentId: dept, code, name: `Lab group ${code}`, status: 'Active', createdBy: 'seed-departments' } },
        { upsert: true }
      );
    }

    // Semesters BT1..BT8 (existing ones are left untouched).
    for (let sem = 1; sem <= 8; sem += 1) {
      const semesterId = `BT${sem}`;
      await Semester.updateOne(
        { semesterId },
        { $setOnInsert: { semesterId, name: `Semester ${sem}`, courseId: dept, session: TERM } },
        { upsert: true }
      );
    }

    // Full subject catalogue: 6 subjects × 8 semesters per department.
    const subjects = [];
    for (let sem = 1; sem <= 8; sem += 1) {
      const semesterId = `BT${sem}`;
      for (const template of SUBJECT_TEMPLATE) {
        const subjectId = `BT${dept}${sem}${template.suffix}`;
        subjects.push({ subjectId, semesterId });
        await Subject.updateOne(
          { subjectId },
          {
            $setOnInsert: {
              subjectId,
              name: `${template.label} ${sem} - ${course.name}`,
              semesterId,
              credits: template.credits,
              type: template.type,
              status: 'Active',
              subjectCode: `BT${dept}${sem}${template.suffix}`,
              programmeApprovalId: String(approval._id),
              batchId,
              syllabusVersion: SYLLABUS,
              effectiveTerm: TERM,
              approvedBy: 'College Admin',
              approvedAt: new Date(),
              createdBy: 'seed-departments'
            }
          },
          { upsert: true }
        );
      }
    }

    // Faculty for every department, each assigned to the whole catalogue.
    const facultyIds = [];
    for (let i = 1; i <= 6; i += 1) {
      const facultyId = `FT-${dept}-${String(i).padStart(2, '0')}`;
      facultyIds.push(facultyId);
      await Faculty.updateOne(
        { facultyId },
        {
          $setOnInsert: {
            facultyId, password, name: `Faculty ${dept} ${i}`,
            email: `${facultyId.toLowerCase()}@college.edu`,
            departmentId: dept, schoolId, qualification: 'M.Tech/PhD',
            createdBy: 'seed-departments'
          }
        },
        { upsert: true }
      );
    }
    for (const facultyId of facultyIds) {
      for (const subject of subjects) {
        await FacultySubject.updateOne(
          { facultyId, subjectId: subject.subjectId },
          { $setOnInsert: { facultyId, subjectId: subject.subjectId, semesterId: subject.semesterId, courseId: dept } },
          { upsert: true }
        );
      }
    }

    // 50 students per department across 8 semesters / sections / lab groups.
    for (let i = 1; i <= 50; i += 1) {
      const rollno = `${dept}-2025-${String(i).padStart(3, '0')}`;
      const semesterId = `BT${((i - 1) % 8) + 1}`;
      await Student.updateOne(
        { rollno },
        {
          $setOnInsert: {
            rollno, password, name: `Student ${dept} ${i}`,
            email: `${rollno.toLowerCase()}@college.edu`,
            courseId: dept, schoolId, semesterId,
            section: SECTIONS[i % SECTIONS.length],
            labGroup: LAB_GROUPS[i % LAB_GROUPS.length],
            enrol: `ENR-${rollno}`,
            batchId, programmeApprovalId: String(approval._id), syllabusVersion: SYLLABUS,
            academicYear: '2025-26', enrolledOn: new Date('2025-07-01'),
            enrolmentStatus: 'Active', collegeId: 'MAIN', createdBy: 'seed-departments'
          }
        },
        { upsert: true }
      );
    }

    summary.push({
      department: dept,
      students: 50,
      faculty: facultyIds.length,
      subjects: subjects.length,
      semesters: 8,
      batch: batchId
    });
  }

  console.log(`Demo department data ready (password: ${passwordPlain})`);
  console.table(summary);
  console.log(`TOTAL: ${summary.reduce((n, r) => n + r.students, 0)} students, ${summary.reduce((n, r) => n + r.faculty, 0)} faculty, ${summary.reduce((n, r) => n + r.subjects, 0)} subjects`);
} finally {
  await mongoose.disconnect();
}
