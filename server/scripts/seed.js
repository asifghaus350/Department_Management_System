import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import Admin from '../src/models/Admin.js';
import Student from '../src/models/Student.js';
import Faculty from '../src/models/Faculty.js';
import Course from '../src/models/Course.js';
import Semester from '../src/models/Semester.js';
import Subject from '../src/models/Subject.js';
import FacultySubject from '../src/models/FacultySubject.js';
import Timetable from '../src/models/Timetable.js';
import Attendance from '../src/models/Attendance.js';
import Announcement from '../src/models/Announcement.js';
import FacultyAssignment from '../src/models/FacultyAssignment.js';
import Assignment from '../src/models/Assignment.js';
import Exam from '../src/models/Exam.js';
import Hod from '../src/models/Hod.js';
import Dean from '../src/models/Dean.js';
import Notification from '../src/models/Notification.js';
import Event from '../src/models/Event.js';
import LeaveRequest from '../src/models/LeaveRequest.js';
import AcademicSession from '../src/models/AcademicSession.js';
import Marks from '../src/models/Marks.js';
import Book from '../src/models/Book.js';
import HostelRoom from '../src/models/HostelRoom.js';
import Bus from '../src/models/Bus.js';
import BookIssue from '../src/models/BookIssue.js';
import HostelAllocation from '../src/models/HostelAllocation.js';
import HostelComplaint from '../src/models/HostelComplaint.js';
import TransportPass from '../src/models/TransportPass.js';
import PasswordResetRequest from '../src/models/PasswordResetRequest.js';
import FeeStructure from '../src/models/FeeStructure.js';
import FeePayment from '../src/models/FeePayment.js';
import TeachingAllocation from '../src/models/TeachingAllocation.js';
import AttendanceCorrection from '../src/models/AttendanceCorrection.js';
import AttendanceReminder from '../src/models/AttendanceReminder.js';
import MarkSheetReview from '../src/models/MarkSheetReview.js';
import HodPermission from '../src/models/HodPermission.js';
import AttendanceSession from '../src/models/AttendanceSession.js';
import ResultPublication from '../src/models/ResultPublication.js';
import School from '../src/models/School.js';
import DeanPermission from '../src/models/DeanPermission.js';
import SharedFacultyRequest from '../src/models/SharedFacultyRequest.js';
import ResourceRequest from '../src/models/ResourceRequest.js';
import LabBooking from '../src/models/LabBooking.js';
import ResultApproval from '../src/models/ResultApproval.js';
import AuditLog from '../src/models/AuditLog.js';
import DeanNotice from '../src/models/DeanNotice.js';
import ExamCell from '../src/models/ExamCell.js';
import ExamSession from '../src/models/ExamSession.js';
import ExamRegistration from '../src/models/ExamRegistration.js';
import AdmitCard from '../src/models/AdmitCard.js';
import AdmitCardCorrection from '../src/models/AdmitCardCorrection.js';
import Setting from '../src/models/Setting.js';
import PlacementDrive from '../src/models/PlacementDrive.js';
import PlacementApplication from '../src/models/PlacementApplication.js';
import Project from '../src/models/Project.js';
import ProjectSubmission from '../src/models/ProjectSubmission.js';

dotenv.config();

const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms';
const hash = (value) => bcrypt.hash(value, 10);
const date = (value) => new Date(`${value}T00:00:00.000Z`);

async function seed() {
  await mongoose.connect(uri);
  const collections = [
    Admin, Student, Faculty, Course, Semester, Subject, FacultySubject,
    Timetable, Attendance, Announcement, FacultyAssignment, Assignment, Exam,
    Hod, Dean, Notification, Event, LeaveRequest, AcademicSession, Marks,
    Book, HostelRoom, Bus, BookIssue, HostelAllocation, HostelComplaint, TransportPass, PasswordResetRequest,
    FeeStructure, FeePayment,
    TeachingAllocation, AttendanceCorrection, AttendanceReminder, MarkSheetReview,
    HodPermission, AttendanceSession, ResultPublication,
    School, DeanPermission, SharedFacultyRequest, ResourceRequest, LabBooking, ResultApproval, AuditLog, DeanNotice,
    ExamCell, ExamSession, ExamRegistration, AdmitCard, AdmitCardCorrection, Setting,
    PlacementDrive, PlacementApplication, Project, ProjectSubmission
  ];
  await Promise.all(collections.map((model) => model.deleteMany({})));
  console.log('Cleared existing data');

  // --- Admin ---
  await Admin.create({ username: 'admin', password: await hash('admin123'), name: 'Administrator', phone: '9990000000' });
  await Setting.create({
    key: 'global',
    minAttendance: 75,
    institutionName: 'Aligarh Muslim University',
    examTitle: 'End Semester Examination',
    examRegistrationEnabled: true,
    admitRequireFees: true,
    admitRequireAttendance: true,
    admitReleaseDate: date('2026-12-01'),
    services: {
      library: true, placements: true, projects: true,
      certificates: true, hostel: false, transport: false
    }
  });
  await Hod.create({
    hodId: 'HD1', password: await hash('hod123'), name: 'Dr. Nadia Rahman', schoolId: 'ENG',
    email: 'nadia.rahman@manuu.edu.in', phone: '9990000001', departmentId: 'CS', schoolId: 'ENG',
    qualification: 'Ph.D', address: 'Hyderabad'
  });
  await Hod.create({
    hodId: 'HD2', password: await hash('hod123'), name: 'Dr. Raviendra Singh', schoolId: 'ENG',
    email: 'raviendra.singh@manuu.edu.in', phone: '9990000003', departmentId: 'EC',
    qualification: 'Ph.D', address: 'Hyderabad'
  });
  await HodPermission.create([
    { departmentId: 'CS', schoolId: 'ENG', view: true, assign: true, approve: true, publish: true, export: true },
    { departmentId: 'EC', view: true, assign: true, approve: true, publish: true, export: true }
  ]);
  await Dean.create({
    deanId: 'DN1', password: await hash('dean123'), name: 'Prof. A. H. Siddiqui', schoolId: 'ENG',
    email: 'dean@manuu.edu.in', phone: '9990000002', qualification: 'Ph.D',
    address: 'Hyderabad'
  });

  await ExamCell.create({
    examCellId: 'EC1', password: await hash('examcell123'), name: 'Exam Cell Officer',
    email: 'examcell@manuu.edu.in', phone: '9990000004', departmentId: 'CS'
  });

  // --- School (Dean's assigned scope) ---
  await School.create({
    schoolId: 'ENG', name: 'School of Engineering', code: 'ENG', currentTerm: '2026-27', deanId: 'DN1'
  });
  await DeanPermission.create({
    schoolId: 'ENG', view: true, review: true, approve: true, forward: true, publish: true,
    export: true, resultApprovalRequired: true
  });

  // --- Courses & semesters ---
  await Course.create([
    { courseId: 'CS', name: 'Computer Science & Engineering', courseType: 'B.Tech', schoolId: 'ENG' },
    { courseId: 'EC', name: 'Electronics & Communication', courseType: 'B.Tech', schoolId: 'ENG' },
    { courseId: 'MECH', name: 'Mechanical Engineering', courseType: 'B.Tech', schoolId: 'ENG' },
    { courseId: 'SCH', name: 'School (Classes 5–12)', courseType: 'School' }
  ]);
  await Semester.create([
    ...Array.from({ length: 8 }, (_, i) => ({
      semesterId: `BT${i + 1}`,
      name: `Semester ${i + 1}`,
      courseId: 'CS',
      kind: 'Semester'
    })),
    ...Array.from({ length: 8 }, (_, i) => {
      const grade = i + 5;
      return ['A', 'B'].map((section) => ({
        semesterId: `CL${grade}${section}`,
        name: `Class ${grade} – ${section}`,
        courseId: 'SCH',
        kind: 'Session',
        session: '2026-27',
        section,
        grade: String(grade)
      }));
    }).flat()
  ]);
  await AcademicSession.create([
    { sessionId: '2025-26', label: 'Academic Session 2025–26', startDate: date('2025-07-01'), endDate: date('2026-06-30') },
    { sessionId: '2026-27', label: 'Academic Session 2026–27', startDate: date('2026-07-01'), endDate: date('2027-06-30'), isCurrent: true }
  ]);

  // --- Subjects ---
  await Subject.create([
    { subjectId: 'BTCS111EST', name: 'Mathematics I', semesterId: 'BT1' },
    { subjectId: 'BTCS101BST', name: 'Physics', semesterId: 'BT1' },
    { subjectId: 'BTCS112PCT', name: 'Programming in C', semesterId: 'BT1' },
    { subjectId: 'BTCS211PCT', name: 'Data Structures', semesterId: 'BT2' },
    { subjectId: 'BTCS311PCT', name: 'Database Systems', semesterId: 'BT3' },
    { subjectId: 'BTCS412PCT', name: 'Operating Systems', semesterId: 'BT4' },
    { subjectId: 'BTCS511EST', name: 'Machine Learning', semesterId: 'BT5' },
    { subjectId: 'BTCS612PCT', name: 'Distributed Systems', semesterId: 'BT6' }
  ]);

  // --- Faculty ---
  await Faculty.create([
    {
      facultyId: 'FT1', password: await hash('faculty123'), name: 'Khaleda Afroaz', departmentId: 'CS', schoolId: 'ENG',
      email: 'khaledaafroaz@manuu.edu.in', qualification: 'Ph.D',
      address: 'Hyderabad', researchInterest: 'Data Mining, Machine Learning, Artificial Intelligence'
    },
    {
      facultyId: 'FT2', password: await hash('faculty123'), name: 'Khalid Ahmed', departmentId: 'CS', schoolId: 'ENG',
      email: 'khalid.ahmed@manuu.edu.in', qualification: 'M.Tech',
      address: 'Hyderabad', researchInterest: 'Networks, Operating Systems'
    },
    {
      facultyId: 'FT3', password: await hash('faculty123'), name: 'Priya Sharma', departmentId: 'CS', schoolId: 'ENG',
      email: 'priya.sharma@manuu.edu.in', qualification: 'Ph.D',
      address: 'Hyderabad', researchInterest: 'Databases, Information Retrieval'
    }
  ]);

  // --- Students ---
  const studentNames = ['Asif Khan', 'Ayesha Siddiqua', 'Rahul Verma', 'Sana Fatima', 'Imran Ali', 'Meera Nair'];
  const studentPassword = await hash('student123');
  await Student.create(
    studentNames.map((name, i) => ({
      rollno: `2023CS00${i + 1}`,
      enroll: `ENR2023${String(i + 1).padStart(3, '0')}`,
      password: studentPassword,
      name,
      email: `student${i + 1}@manuu.edu.in`,
      courseId: 'CS',
      schoolId: 'ENG',
      semesterId: 'BT1',
      section: 'A',
      session: '2026-27',
      dob: date(`200${i % 3}-0${(i % 9) + 1}-1${i % 9}`),
      address: 'Hyderabad, Telangana'
    }))
  );

  // --- Faculty subject allotments ---
  await FacultySubject.create([
    { facultyId: 'FT1', subjectId: 'BTCS111EST', semesterId: 'BT1', courseId: 'CS' },
    { facultyId: 'FT1', subjectId: 'BTCS101BST', semesterId: 'BT1', courseId: 'CS' },
    { facultyId: 'FT2', subjectId: 'BTCS112PCT', semesterId: 'BT1', courseId: 'CS' },
    { facultyId: 'FT2', subjectId: 'BTCS211PCT', semesterId: 'BT2', courseId: 'CS' },
    { facultyId: 'FT3', subjectId: 'BTCS311PCT', semesterId: 'BT3', courseId: 'CS' }
  ]);

  // --- Timetable (fixed day casing) ---
  const slots = [];
  const times = ['09:00 AM', '10:00 AM', '11:00 AM', '12:00 PM', '02:00 PM', '03:00 PM', '04:00 PM'];
  const weekSubjects = ['BTCS111EST', 'BTCS101BST', 'BTCS112PCT'];
  ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'].forEach((day, d) => {
    slots.push({
      semesterId: 'BT1', day, time: times[0], roomno: `F${20 + d}`,
      courseId: 'CS', subjectId: weekSubjects[d % weekSubjects.length], publishedAt: new Date(), publishedBy: 'seed'
    });
    slots.push({
      semesterId: 'BT1', day, time: times[1], roomno: `F${25 + d}`,
      courseId: 'CS', subjectId: weekSubjects[(d + 1) % weekSubjects.length], publishedAt: new Date(), publishedBy: 'seed'
    });
  });
  await Timetable.create(slots);

  // --- Attendance for the last 10 weekdays ---
  const attendance = [];
  const rollnos = studentNames.map((_, i) => `2023CS00${i + 1}`);
  for (let i = 0; i < 10; i++) {
    const day = new Date();
    day.setUTCDate(day.getUTCDate() - i);
    if ([0, 6].includes(day.getUTCDay())) continue;
    const attendanceDate = new Date(day.toISOString().slice(0, 10) + 'T00:00:00.000Z');
    rollnos.forEach((rollno, index) => {
      attendance.push({
        facultyId: 'FT1', rollno, semesterId: 'BT1', subjectId: 'BTCS111EST',
        attendanceDate,
        status: (index + i) % 7 === 0 ? 'Absent' : 'Present'
      });
    });
  }
  await Attendance.create(attendance);

  // --- Announcements ---
  await Announcement.create([
    { title: 'Mid semester test', content: 'Mid semester tests will begin from 15th December. Check the exam schedule.', courseId: 'CS', programmeId: 'CS', audienceScope: 'programme', sender: 'Exam Cell', publishDate: date('2026-11-20'), date: date('2026-11-20'), published: true },
    { title: 'Assignment deadline', content: 'All pending assignments must be submitted before the end of this week.', courseId: 'CS', audienceScope: 'batch', batch: 'BT1', sender: 'FT1', publishDate: date('2026-11-18'), date: date('2026-11-18'), published: true },
    { title: 'Guest lecture', content: 'Guest lecture on Artificial Intelligence by Dr. Khaleda Afroaz on Friday.', courseId: 'CS', audienceScope: 'all', sender: 'Admin', publishDate: date('2026-11-15'), date: date('2026-11-15'), published: true, expiresAt: date('2026-12-31') },
    { title: 'Fee verification drive', content: 'Students with pending fee verification must submit receipts to the Accounts Office by 10th December.', courseId: 'CS', category: 'fee-verification', audienceScope: 'department', departmentId: 'CS', sender: 'Accounts Office', publishDate: date('2026-12-01'), date: date('2026-12-01'), published: true }
  ]);

  // --- Assignment fan-out ---
  const master = await FacultyAssignment.create({
    semesterId: 'BT1', subjectId: 'BTCS111EST', assignmentName: 'Assignment 1 – Matrices',
    description: 'Solve all questions from unit 1 and submit in class.',
    dueDate: date('2026-12-05'), createdBy: 'FT1'
  });
  await Assignment.create(
    rollnos.map((rollno, i) => ({
      facultyAssignmentId: master._id, semesterId: 'BT1', rollno,
      subjectId: 'BTCS111EST', assignmentName: master.assignmentName,
      description: master.description, dueDate: master.dueDate,
      answer: i === 0 ? 'Solutions uploaded.' : '',
      completionStatus: i === 0 ? 'Complete' : 'Incomplete'
    }))
  );

  // --- Exam session, date sheet, registrations and one issued admit card ---
  const sessionId = 'ODD-2026-27-BT1';
  await ExamSession.create({
    sessionId,
    name: 'Odd Semester Examination 2026-27',
    academicYear: '2026-27',
    semesterId: 'BT1',
    courseId: 'CS',
    registrationOpen: date('2026-11-01'),
    registrationDeadline: date('2026-12-20'),
    examFee: 1500,
    backlogSubjects: [{ subjectId: 'BTCS111EST', name: 'Mathematics I (Backlog)', paperCode: 'BTCS111EST-B' }],
    schedulePublished: true,
    admitReleaseDate: date('2026-12-01'),
    centre: 'Exam Hall A, Main Campus',
    instructions: 'Reach the centre 15 minutes before reporting time. Carry this card and your college ID. Electronic devices are not allowed.',
    status: 'Published',
    active: true
  });
  await Exam.create([
    { subjectId: 'BTCS111EST', subjectName: 'Mathematics I', sessionId, paperCode: 'BTCS111EST', reportingTime: '08:30 AM', venue: 'Exam Hall A', date: date('2026-12-03'), time: '09:00 – 12:00 AM', room: 'F24' },
    { subjectId: 'BTCS412PCT', subjectName: 'Operating Systems', sessionId, paperCode: 'BTCS412PCT', reportingTime: '08:30 AM', venue: 'Exam Hall A', date: date('2026-12-07'), time: '09:00 – 12:00 AM', room: 'F25' },
    { subjectId: 'BTCS101BST', subjectName: 'Physics', sessionId, paperCode: 'BTCS101BST', reportingTime: '08:30 AM', venue: 'Exam Hall A', date: date('2026-12-12'), time: '09:00 – 12:00 AM', room: 'F24' },
    { subjectId: 'BTCS612PCT', subjectName: 'Distributed Systems', sessionId, paperCode: 'BTCS612PCT', reportingTime: '08:30 AM', venue: 'Exam Hall A', date: date('2026-12-14'), time: '09:00 – 12:00 AM', room: 'F25' },
    { subjectId: 'BTCS511EST', subjectName: 'Machine Learning', sessionId, paperCode: 'BTCS511EST', reportingTime: '08:30 AM', venue: 'Exam Hall A', date: date('2026-12-18'), time: '09:00 – 12:00 AM', room: 'F24' }
  ]);
  const subjectsForForm = [
    { subjectId: 'BTCS111EST', subjectName: 'Mathematics I', paperCode: 'BTCS111EST', type: 'Regular' },
    { subjectId: 'BTCS101BST', subjectName: 'Physics', paperCode: 'BTCS101BST', type: 'Regular' }
  ];
  await ExamRegistration.create(rollnos.slice(0, 5).map((rollno, i) => ({
    rollno,
    name: studentNames[i],
    courseId: 'CS',
    semesterId: 'BT1',
    academicYear: '2026-27',
    sessionId,
    papers: subjectsForForm,
    examFee: 1500,
    status: 'Approved',
    acknowledgementNo: `EXR-${sessionId}-${rollno}`,
    submittedAt: date('2026-11-25'),
    reviewedBy: 'EC1',
    reviewedAt: date('2026-11-26'),
    remark: 'Form verified by the Exam Cell'
  })));
  await AdmitCard.create({
    rollno: rollnos[0],
    name: studentNames[0],
    courseId: 'CS',
    semesterId: 'BT1',
    sessionId,
    version: 1,
    status: 'Available',
    papers: [
      { ...subjectsForForm[0], date: date('2026-12-03'), time: '09:00 – 12:00 AM', reportingTime: '08:30 AM', venue: 'Exam Hall A' },
      { ...subjectsForForm[1], date: date('2026-12-12'), time: '09:00 – 12:00 AM', reportingTime: '08:30 AM', venue: 'Exam Hall A' }
    ],
    snapshot: {
      name: studentNames[0],
      photo: '',
      enrollmentNo: 'ENR2023001',
      programme: 'Computer Science & Engineering',
      semester: 'Semester 1',
      session: 'Odd Semester Examination 2026-27',
      centre: 'Exam Hall A, Main Campus',
      institutionName: 'Aligarh Muslim University',
      examTitle: 'End Semester Examination',
      instructions: 'Reach the centre 15 minutes before reporting time. Carry your college ID.'
    },
    issuedBy: 'EC1',
    issuedAt: date('2026-11-27')
  });

  // --- Notifications ---
  await Notification.create([
    { title: 'Welcome to the new portal', message: 'The Department Management System is now live for all users.', audience: 'all', createdBy: 'admin' },
    { title: 'Faculty meeting', message: 'Faculty meeting at 3:00 PM in the conference room.', audience: 'faculty', departmentId: 'CS', schoolId: 'ENG', createdBy: 'HD1' },
    { title: 'Semester fee reminder', message: 'Please complete your fee payment before the due date.', audience: 'student', createdBy: 'DN1' }
  ]);

  // --- Academic calendar ---
  await Event.create([
    { title: 'Mid semester examinations', description: 'Written tests for all first-year subjects.', date: date('2026-12-15'), time: '09:00 AM', location: 'Exam Hall A', audience: 'all' },
    { title: 'Guest lecture: AI in Education', description: 'By Dr. Khaleda Afroaz, Department of CSE.', date: date('2026-12-04'), time: '11:00 AM', location: 'Seminar Hall', audience: 'student', departmentId: 'CS' },
    { title: 'Board of Studies meeting', description: 'Curriculum review for the next academic year.', date: date('2026-12-10'), time: '02:00 PM', location: 'Conference Room', audience: 'hod' },
    { title: 'Annual sports day', description: 'Inter-department sports competition.', date: date('2026-12-20'), time: '08:00 AM', location: 'Ground', audience: 'all' }
  ]);

  // --- Leave / OD requests ---
  await LeaveRequest.create([
    {
      applicantId: '2023CS001', applicantName: 'Asif Khan', role: 'student', departmentId: 'CS', schoolId: 'ENG',
      type: 'Leave', fromDate: date('2026-12-01'), toDate: date('2026-12-03'),
      reason: 'Family function', status: 'Pending'
    },
    {
      applicantId: 'FT2', applicantName: 'Khalid Ahmed', role: 'faculty', departmentId: 'CS', schoolId: 'ENG',
      type: 'OD', fromDate: date('2026-12-05'), toDate: date('2026-12-05'),
      reason: 'Conference presentation', status: 'Pending'
    },
    {
      applicantId: '2023CS003', applicantName: 'Rahul Verma', role: 'student', departmentId: 'CS', schoolId: 'ENG',
      type: 'Permission', fromDate: date('2026-11-28'), toDate: date('2026-11-28'),
      reason: 'Medical appointment', status: 'Approved', reviewedBy: 'HD1', reviewedAt: date('2026-11-25'), remark: 'Approved'
    }
  ]);

  // --- Library demo data ---
  await Book.create([
    { title: 'Data Structures and Algorithms', author: 'Narasimha Karumanchi', isbn: '9788120349387', category: 'Computer Science', publisher: 'CareerMonk', year: '2017', rack: 'A-12', copies: 5, available: 5 },
    { title: 'Database Management Systems', author: 'Raghu Ramakrishnan', isbn: '9780073375632', category: 'Computer Science', publisher: 'McGraw Hill', year: '2014', rack: 'B-04', copies: 4, available: 4 },
    { title: 'Engineering Mathematics', author: 'B. S. Grewal', isbn: '9788131808153', category: 'Mathematics', publisher: 'Khanna Publishers', year: '2018', rack: 'C-09', copies: 6, available: 6 }
  ]);

  // --- Library issued book demo (one overdue) ---
  await BookIssue.create({
    bookId: (await Book.findOne({ title: 'Database Management Systems' }))._id,
    title: 'Database Management Systems',
    memberId: '2023CS001', memberName: studentNames[0], memberRole: 'student',
    issueDate: date('2026-11-10'), dueDate: date('2026-11-24'), status: 'Issued'
  });

  // --- Placement demo data ---
  await PlacementDrive.create([
    {
      driveId: 'PL-INFO-2026', company: 'Infosys', role: 'Systems Engineer', package: '₹8 LPA',
      location: 'Hyderabad', description: 'Campus recruitment for final-year students.',
      eligibility: { courseIds: ['CS'], minPercentage: 60, semesters: ['BT1'] },
      applicationDeadline: date('2026-12-20'), driveDate: date('2026-12-28'),
      status: 'Published', createdBy: 'admin'
    },
    {
      driveId: 'PL-TCS-2026', company: 'TCS', role: 'Assistant System Engineer', package: '₹7 LPA',
      location: 'Bangalore', description: 'National campus hire drive.',
      eligibility: { courseIds: [], minPercentage: 50, semesters: [] },
      applicationDeadline: date('2027-01-10'), driveDate: date('2027-01-20'),
      status: 'Published', createdBy: 'admin'
    }
  ]);
  await PlacementApplication.create({
    driveId: 'PL-TCS-2026', rollno: '2023CS002', studentName: studentNames[1], status: 'Shortlisted'
  });

  // --- Project demo data ---
  await Project.create({
    projectId: 'PRJ-BT1-01', title: 'College Library Management System',
    description: 'Build a web-based library catalogue and issue/return system.',
    semesterId: 'BT1', courseId: 'CS',
    team: ['2023CS001', '2023CS002'], guideId: 'FT1', guideName: 'Dr. Sarah Khan',
    milestones: [
      { title: 'Proposal', dueDate: date('2026-12-10'), description: 'Submit project proposal' },
      { title: 'Mid review', dueDate: date('2027-01-15'), description: 'Demo of core features' },
      { title: 'Final submission', dueDate: date('2027-03-01'), description: 'Final report and viva' }
    ],
    status: 'Active', createdBy: 'admin'
  });
  await ProjectSubmission.create({
    projectId: 'PRJ-BT1-01', milestoneTitle: 'Proposal', team: ['2023CS001', '2023CS002'],
    submittedBy: '2023CS001', note: 'Proposal covering scope and tech stack.',
    status: 'Reviewed', feedback: 'Good scope. Add a timeline.', reviewedBy: 'FT1', reviewedAt: date('2026-12-11')
  });

  // --- Hostel demo data ---
  const rooms = [];
  ['B-101', 'B-102', 'G-201'].forEach((roomNo, i) => rooms.push({
    roomNo,
    hostelName: roomNo.startsWith('G') ? 'Girls Hostel' : 'Boys Hostel',
    capacity: 2,
    occupants: [],
    feePerMonth: 1500,
    status: 'Available'
  }));
  await HostelRoom.create(rooms);

  // --- Transport demo data ---
  await Bus.create([
    { busNo: 'BUS-01', routeName: 'University → City Centre', driverName: 'R. Kumar', capacity: 40, timing: '08:00 AM', stoppages: ['Main Gate', 'City Centre', 'Railway Station'], status: 'Active' },
    { busNo: 'BUS-02', routeName: 'University → Satellite Campus', driverName: 'S. Ali', capacity: 35, timing: '09:00 AM', stoppages: ['Main Gate', 'Satellite Campus'], status: 'Active' }
  ]);

  // --- Fee structures for each semester ---
  await FeeStructure.create(
    Array.from({ length: 8 }, (_, i) => ({
      courseId: 'CS',
      semesterId: `BT${i + 1}`,
      session: '2026-27',
      heads: [
        { name: 'Tuition fee', category: 'Tuition', amount: 25000 },
        { name: 'Development fee', category: 'Development', amount: 3000 },
        { name: 'Library & lab', category: 'Lab', amount: 2000 },
        { name: 'Examination fee', category: 'Exam', amount: 1500 }
      ],
      dueDate: date('2026-12-31'),
      lateFinePerDay: 50,
      maxLateFine: 3000,
      notes: 'Pay at the accounts office or through the online gateway.'
    }))
  );

  // --- HOD governance: teaching allocations (who teaches whom) ---
  await TeachingAllocation.create([
    { facultyId: 'FT1', facultyName: 'Khaleda Afroaz', courseId: 'CS', semesterId: 'BT1', batch: '2025-29', section: 'A', subjectId: 'BTCS111EST', subjectName: 'Mathematics I', status: 'Approved', startDate: date('2026-07-01'), approvedBy: 'HD1', approvedAt: date('2026-07-01'), createdBy: 'HD1' },
    { facultyId: 'FT1', facultyName: 'Khaleda Afroaz', courseId: 'CS', semesterId: 'BT1', batch: '2025-29', section: 'B', subjectId: 'BTCS101BST', subjectName: 'Physics', status: 'Approved', startDate: date('2026-07-01'), approvedBy: 'HD1', approvedAt: date('2026-07-01'), createdBy: 'HD1' },
    { facultyId: 'FT2', facultyName: 'Khalid Ahmed', courseId: 'CS', semesterId: 'BT1', batch: '2025-29', section: 'A', subjectId: 'BTCS112PCT', subjectName: 'Programming in C', status: 'Approved', startDate: date('2026-07-01'), approvedBy: 'HD1', approvedAt: date('2026-07-01'), createdBy: 'HD1' },
    { facultyId: 'FT3', facultyName: 'Priya Sharma', courseId: 'CS', semesterId: 'BT2', batch: '2025-29', section: 'A', subjectId: 'BTCS211PCT', subjectName: 'Data Structures', status: 'Proposed', remark: 'Awaiting HOD approval', createdBy: 'admin' }
  ]);

  // One timetable slot awaiting HOD review (department office proposal).
  await Timetable.create({
    semesterId: 'BT1', courseId: 'CS', day: 'MONDAY', time: '11:00 AM', roomno: '204',
    subjectId: 'BTCS111EST', section: 'A', batch: '2025-29', classType: 'Lecture',
    status: 'Pending', remark: 'Proposed by department office'
  });

  // One attendance correction request awaiting HOD decision.
  await AttendanceCorrection.create({
    facultyId: 'FT1', facultyName: 'Khaleda Afroaz', rollno: '2023CS001',
    subjectId: 'BTCS111EST', semesterId: 'BT1', section: 'A',
    attendanceDate: date('2026-11-25'), oldStatus: 'Absent', newStatus: 'Present',
    reason: 'Student was present; marked absent by mistake in the register.'
  });

  await Announcement.create({
    title: 'Department meeting', content: 'HOD meeting with all faculty at 4:00 PM in Room 204.',
    courseId: 'CS', audienceScope: 'department', departmentId: 'CS'
  });

  console.log('Seed complete');
  console.log('Accounts — admin/admin123 | hod/HD1/hod123 | dean/DN1/dean123');
  console.log('           student/2023CS001/student123 | faculty/FT1/faculty123 | examCell/EC1/examcell123');
  await mongoose.disconnect();
}

seed().catch((error) => {
  console.error(error);
  process.exit(1);
});
