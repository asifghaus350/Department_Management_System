import mongoose from 'mongoose';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Book from '../models/Book.js';
import BookIssue from '../models/BookIssue.js';
import CertificateRequest from '../models/CertificateRequest.js';
import PlacementDrive from '../models/PlacementDrive.js';
import PlacementApplication from '../models/PlacementApplication.js';
import Project from '../models/Project.js';
import ProjectSubmission from '../models/ProjectSubmission.js';
import Notification from '../models/Notification.js';
import { getSettings } from '../utils/settings.js';
import { loadStudent } from './studentPortalController.js';
import { collegeIdQuery, collegeQuery, requestCollegeFilter } from '../middleware/collegeScope.js';
import { collegeOf } from '../utils/authority.js';
import { certificateBlockers } from './certificateController.js';
import { sendError } from '../utils/crud.js';
import { academicDateKey } from '../services/academicOccurrence.js';
import { lateFine } from './libraryController.js';
import { publishedPercentages } from '../utils/publishedResults.js';
import { endOfAcademicDay } from '../utils/academicTime.js';

// A deadline given as a date ("2027-01-10", saved as UTC midnight) means the
// whole of that day in the college's time zone, not 05:30 IST on it (MA6). A
// deadline saved with a real time of day is kept to that exact moment.
export function deadlinePassed(deadline, settings, now = new Date()) {
  const due = new Date(deadline);
  if (Number.isNaN(due.getTime())) return true;
  const wholeDay = due.getUTCHours() === 0 && due.getUTCMinutes() === 0 && due.getUTCSeconds() === 0 && due.getUTCMilliseconds() === 0;
  if (!wholeDay) return due < now;
  return academicDateKey(now, settings?.academicTimezone || '') > due.toISOString().slice(0, 10);
}

const isId = (id) => mongoose.isValidObjectId(id);

// Which services are enabled for the current college. Students never get a
// link to a service that is switched off.
export async function enabledServices(req, res) {
  try {
    const settings = await getSettings();
    res.json(settings.services || {});
  } catch (error) {
    sendError(res, error, 'Could not load enabled services');
  }
}

/* ---------------- Library ---------------- */

// GET /api/student/library — issued books with computed overdue / due status
export async function myLibrary(req, res) {
  try {
    const settings = await getSettings();
    if (settings.services?.library === false) return res.status(403).json({ message: 'Library service is not enabled' });
    const rows = await BookIssue.find({ memberId: req.user.identifier, memberRole: 'student' })
      .sort({ issueDate: -1 }).lean();
    const now = new Date();
    const enriched = rows.map((r) => {
      const overdue = r.status === 'Issued' && new Date(r.dueDate) < now;
      const daysLeft = r.status === 'Issued' ? Math.ceil((new Date(r.dueDate) - now) / 86400000) : null;
      // While the book is out, the fine is what returning it now would cost
      // (MA11); a returned book keeps the fine charged on return.
      const accrued = overdue ? lateFine(r.dueDate, now) : null;
      return {
        ...r,
        fine: accrued ? accrued.fine : (r.fine || 0),
        lateDays: accrued ? accrued.lateDays : 0,
        overdue,
        daysLeft,
        returnRequested: r.status === 'Issued' && Boolean(r.returnRequestedAt),
        statusLabel: r.status === 'Returned' ? 'Returned'
          : r.returnRequestedAt ? 'Return requested' : overdue ? 'Overdue' : 'Issued'
      };
    });
    res.json({
      rows: enriched,
      summary: {
        issued: enriched.filter((r) => r.status === 'Issued').length,
        overdue: enriched.filter((r) => r.overdue).length,
        returned: enriched.filter((r) => r.status === 'Returned').length,
        fine: enriched.reduce((n, r) => n + (r.fine || 0), 0)
      }
    });
  } catch (error) {
    sendError(res, error, 'Could not load library record');
  }
}

// POST /api/student/library/return/:id: the student announces they are
// returning their own book. The issue stays Issued (and any fine keeps
// accruing) until the library confirms receipt via /api/library/return/:id.
export async function returnMyBook(req, res) {
  try {
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Issue record not found' });
    const settings = await getSettings();
    if (settings.services?.library === false) return res.status(403).json({ message: 'Library service is not enabled' });
    const issue = await BookIssue.findOne({ _id: req.params.id, memberId: req.user.identifier, memberRole: 'student' });
    if (!issue) return res.status(404).json({ message: 'Issue record not found' });
    if (issue.status === 'Returned') return res.status(400).json({ message: 'Book already returned' });
    if (issue.returnRequestedAt) {
      return res.status(409).json({ message: 'Return already requested. Hand the book over at the library desk.', code: 'RETURN_ALREADY_REQUESTED' });
    }
    issue.returnRequestedAt = new Date();
    issue.returnRequestNote = String(req.body?.note || '').trim().slice(0, 300);
    await issue.save();
    const lateDays = Math.max(0, Math.ceil((issue.returnRequestedAt - new Date(issue.dueDate)) / 86400000));
    res.json({
      ...issue.toObject(),
      lateDays,
      message: 'Return requested. Hand the book over at the library desk; the librarian will confirm it.'
    });
  } catch (error) {
    sendError(res, error, 'Could not return book');
  }
}

/* ---------------- Certificates ---------------- */

// Certificate types with their application requirements.
const CERTIFICATE_TYPES = [
  {
    type: 'Bonafide',
    description: 'Proof of enrolment in the department',
    requirements: ['Active enrolment']
  },
  {
    type: 'Transfer Certificate',
    description: 'Issued when leaving the institution',
    requirements: ['No pending fee dues', 'No library books outstanding', 'HOD approval']
  },
  {
    type: 'Migration Certificate',
    description: 'For transfer to another university',
    requirements: ['Passed the final semester', 'No pending fee dues']
  },
  {
    type: 'Character Certificate',
    description: 'Certificate of good conduct',
    requirements: ['Active enrolment', 'No disciplinary action']
  }
];

// GET /api/student/certificates/options — available types and requirements
export async function certificateOptions(req, res) {
  try {
    const settings = await getSettings();
    if (settings.services?.certificates === false) return res.status(403).json({ message: 'Certificate service is not enabled' });
    const student = await Student.findOne({ rollno: req.user.identifier }).select('rollno semesterId semesterHistory enrolmentStatus -_id').lean();
    if (!student) return res.json(CERTIFICATE_TYPES.map((t) => ({ ...t, eligible: false, reasons: ['Student not found'] })));
    const rows = [];
    for (const t of CERTIFICATE_TYPES) {
      const reasons = await certificateBlockers(student, t.type);
      rows.push({ ...t, eligible: !reasons.length, reasons });
    }
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load certificate options');
  }
}

/* ---------------- Placements ---------------- */

// The percentage used for placement eligibility (B7): the student's published
// results; a manually entered Student.percentage only when no published
// result exists yet. Nothing used to fill Student.percentage, so everyone
// counted as 0%.
export async function placementPercentages(students) {
  const published = await publishedPercentages(students.map((s) => s.rollno));
  return Object.fromEntries(students.map((s) => [s.rollno, published[s.rollno] ?? (Number(s.percentage) || 0)]));
}

// Eligibility check for a drive: programme + percentage + semester.
// `percentage` is the value from placementPercentages.
export async function eligibleForDrive(student, drive, percentage) {
  const e = drive.eligibility || {};
  if (e.courseIds?.length && !e.courseIds.includes(student.courseId)) return false;
  if (e.semesters?.length && !e.semesters.includes(student.semesterId)) return false;
  if (Number(e.minPercentage) > 0) {
    const pct = percentage ?? (await placementPercentages([student]))[student.rollno];
    if (pct < Number(e.minPercentage)) return false;
  }
  return true;
}

// GET /api/student/placements — eligible published drives with own application status
export async function myPlacements(req, res) {
  try {
    const settings = await getSettings();
    if (settings.services?.placements === false) return res.status(403).json({ message: 'Placement service is not enabled' });
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const drives = await PlacementDrive.find({ status: 'Published', collegeId: collegeIdQuery(student.collegeId) }).sort({ applicationDeadline: 1 }).lean();
    const percentage = (await placementPercentages([student]))[student.rollno];
    const eligible = [];
    for (const d of drives) {
      if (await eligibleForDrive(student, d, percentage)) eligible.push(d);
    }
    const applications = await PlacementApplication.find({ rollno: student.rollno }).lean();
    const appMap = Object.fromEntries(applications.map((a) => [a.driveId, a]));
    const now = new Date();
    const rows = eligible.map((d) => {
      const passed = deadlinePassed(d.applicationDeadline, settings, now);
      return { ...d, application: appMap[d.driveId] || null, deadlinePassed: passed, canApply: !passed && !appMap[d.driveId] };
    });
    res.json({ rows, student: { rollno: student.rollno, name: student.name, percentage } });
  } catch (error) {
    sendError(res, error, 'Could not load placement drives');
  }
}

// POST /api/student/placements/:driveId/apply
export async function applyToDrive(req, res) {
  try {
    const settings = await getSettings();
    if (settings.services?.placements === false) return res.status(403).json({ message: 'Placement service is not enabled' });
    const student = await loadStudent(req.user.identifier, req.collegeId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    const drive = await PlacementDrive.findOne({ driveId: req.params.driveId, status: 'Published', collegeId: collegeIdQuery(student.collegeId) }).lean();
    if (!drive) return res.status(404).json({ message: 'Drive not found' });
    if (!(await eligibleForDrive(student, drive))) return res.status(403).json({ message: 'You are not eligible for this drive' });
    if (deadlinePassed(drive.applicationDeadline, settings)) return res.status(400).json({ message: 'The application deadline has passed' });

    const existing = await PlacementApplication.findOne({ driveId: drive.driveId, rollno: student.rollno });
    if (existing) return res.status(409).json({ message: 'You have already applied to this drive' });

    const doc = await PlacementApplication.create({
      collegeId: drive.collegeId || 'MAIN',
      driveId: drive.driveId,
      rollno: student.rollno,
      studentName: student.name,
      status: 'Applied'
    });
    await Notification.create({
      title: 'Placement application submitted',
      message: `Your application to ${drive.company} (${drive.role}) was received.`,
      audience: 'student',
      recipient: student.rollno,
      category: 'request',
      link: '/student/placements',
      recordId: drive.driveId,
      collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
      createdBy: 'placement-cell'
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not apply to drive');
  }
}

// GET /api/admin/placements — all drives (admin/placement cell)
export async function listDrives(req, res) {
  try {
    res.json(await PlacementDrive.find({ collegeId: collegeQuery(req) }).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not list drives');
  }
}

// POST /api/admin/placements — create drive
export async function saveDrive(req, res) {
  try {
    const body = req.body;
    if (!body.driveId || !body.company || !body.role || !body.applicationDeadline) {
      return res.status(400).json({ message: 'driveId, company, role and applicationDeadline are required' });
    }
    const id = req.params.id || body._id;
    if (id && !isId(id)) return res.status(404).json({ message: 'Drive not found' });
    // An edit must target this college's drive; a new drive may not reuse a
    // drive id another college already owns (drive ids are unique overall).
    const college = collegeQuery(req);
    if (id && !(await PlacementDrive.exists({ _id: id, collegeId: college }))) {
      return res.status(404).json({ message: 'Drive not found' });
    }
    const otherCollege = typeof college === 'string' ? { $ne: college } : { $nin: college.$in };
    if (!id && await PlacementDrive.exists({ driveId: body.driveId, collegeId: otherCollege })) {
      return res.status(409).json({ message: 'This drive ID is already used', code: 'DRIVE_ID_TAKEN' });
    }
    const fields = {
      driveId: body.driveId,
      company: body.company,
      role: body.role,
      package: body.package || '',
      location: body.location || '',
      description: body.description || '',
      eligibility: {
        courseIds: Array.isArray(body.eligibility?.courseIds) ? body.eligibility.courseIds : [],
        minPercentage: Number(body.eligibility?.minPercentage) || 0,
        semesters: Array.isArray(body.eligibility?.semesters) ? body.eligibility.semesters : []
      },
      applicationDeadline: new Date(body.applicationDeadline),
      driveDate: body.driveDate ? new Date(body.driveDate) : null,
      status: ['Draft', 'Published', 'Closed'].includes(body.status) ? body.status : 'Draft',
      createdBy: req.user.identifier
    };
    const doc = await PlacementDrive.findOneAndUpdate(
      id ? { _id: id, collegeId: college } : { driveId: fields.driveId, collegeId: college },
      { $set: fields, $setOnInsert: { collegeId: collegeOf(req) } }, {
      new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true
    }).lean();

    if (fields.status === 'Published' && !id) {
      // Notify eligible students that a new drive is open, inside this college only.
      const callerCollege = req.collegeId || req.user?.collegeId || 'MAIN';
      const students = await Student.find({ collegeId: collegeIdQuery(callerCollege) })
        .select('rollno courseId semesterId percentage collegeId -_id').lean();
      const percentages = await placementPercentages(students);
      const notifications = [];
      for (const s of students) {
        if (await eligibleForDrive(s, fields, percentages[s.rollno])) {
          notifications.push({
            title: 'New placement drive',
            message: `${fields.company} is hiring for ${fields.role}. Apply before ${new Date(fields.applicationDeadline).toLocaleDateString('en-IN')}.`,
            audience: 'student',
            recipient: s.rollno,
            category: 'notice',
            link: '/student/placements',
            recordId: fields.driveId,
            collegeId: s.collegeId || callerCollege,
            createdBy: req.user.identifier
          });
        }
      }
      if (notifications.length) await Notification.insertMany(notifications);
    }
    res.status(id ? 200 : 201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save drive');
  }
}

// GET /api/admin/placements/applications?driveId=
export async function listApplications(req, res) {
  try {
    const query = { collegeId: collegeQuery(req) };
    if (req.query.driveId) query.driveId = req.query.driveId;
    res.json(await PlacementApplication.find(query).sort({ appliedAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not list applications');
  }
}

// PUT /api/admin/placements/applications/:id/status
export async function updateApplicationStatus(req, res) {
  try {
    const { status, remark } = req.body;
    if (!['Applied', 'Shortlisted', 'Interview', 'Selected', 'Rejected'].includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    if (!isId(req.params.id)) return res.status(404).json({ message: 'Application not found' });
    const doc = await PlacementApplication.findOneAndUpdate({ _id: req.params.id, collegeId: collegeQuery(req) }, {
      $set: { status, remark: remark || '', updatedAt: new Date() }
    }, { new: true, runValidators: true }).lean();
    if (!doc) return res.status(404).json({ message: 'Application not found' });
    await Notification.create({
      title: `Placement application ${status.toLowerCase()}`,
      message: `Your application to ${doc.driveId} is now ${status.toLowerCase()}.${remark ? ` ${remark}` : ''}`,
      audience: 'student',
      recipient: doc.rollno,
      category: 'request',
      link: '/student/placements',
      recordId: doc.driveId,
      collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
      createdBy: req.user.identifier
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update application');
  }
}

/* ---------------- Projects ---------------- */

// GET /api/student/projects — projects where the student is on the team
export async function myProjects(req, res) {
  try {
    const settings = await getSettings();
    if (settings.services?.projects === false) return res.status(403).json({ message: 'Project service is not enabled' });
    const projects = await Project.find({ team: req.user.identifier }).sort({ createdAt: -1 }).lean();
    const projectIds = projects.map((p) => p.projectId);
    const submissions = await ProjectSubmission.find({ projectId: { $in: projectIds } }).sort({ createdAt: -1 }).lean();
    const rows = projects.map((p) => ({
      ...p,
      submissions: submissions.filter((s) => s.projectId === p.projectId)
    }));
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not load projects');
  }
}

// POST /api/student/projects/:projectId/submissions — team submits against a milestone
export async function submitProject(req, res) {
  try {
    const settings = await getSettings();
    if (settings.services?.projects === false) return res.status(403).json({ message: 'Project service is not enabled' });
    const project = await Project.findOne({ projectId: req.params.projectId, team: req.user.identifier }).lean();
    if (!project) return res.status(404).json({ message: 'Project not found' });
    const milestoneTitle = String(req.body.milestoneTitle || '').trim();
    if (!milestoneTitle) return res.status(400).json({ message: 'Select a milestone' });
    const milestone = project.milestones.find((m) => m.title === milestoneTitle);
    if (!milestone) {
      return res.status(400).json({ message: 'Invalid milestone' });
    }
    // B19: something must be sent, the project must still be running, and a
    // milestone the guide has already reviewed is closed.
    const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
    if (note.length > 1000) return res.status(400).json({ message: 'Keep the note under 1000 characters' });
    if (!req.file && !note) return res.status(400).json({ message: 'Attach a file or write a note' });
    if (project.status === 'Completed') return res.status(409).json({ message: 'This project is completed', code: 'PROJECT_COMPLETED' });
    if (await ProjectSubmission.exists({ projectId: project.projectId, milestoneTitle, status: 'Reviewed' })) {
      return res.status(409).json({ message: 'This milestone has already been reviewed', code: 'MILESTONE_REVIEWED' });
    }
    const late = Boolean(milestone.dueDate) && Date.now() > endOfAcademicDay(milestone.dueDate);
    const doc = await ProjectSubmission.create({
      collegeId: project.collegeId || collegeOf(req),
      projectId: project.projectId,
      milestoneTitle,
      team: project.team,
      submittedBy: req.user.identifier,
      file: req.file ? `/uploads/${req.file.filename}` : '',
      fileName: req.file?.originalname || '',
      note,
      late,
      status: 'Submitted'
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit project work');
  }
}

// GET /api/admin/projects — all projects (admin/faculty)
export async function listProjects(req, res) {
  try {
    // Only the caller's college (HA3).
    const projects = await Project.find(await requestCollegeFilter(req, 'team')).sort({ createdAt: -1 }).lean();
    const ids = projects.map((p) => p.projectId);
    const submissions = await ProjectSubmission.find({ projectId: { $in: ids } }).sort({ createdAt: -1 }).lean();
    res.json(projects.map((p) => ({
      ...p,
      submissions: submissions.filter((s) => s.projectId === p.projectId)
    })));
  } catch (error) {
    sendError(res, error, 'Could not list projects');
  }
}

// POST /api/admin/projects — create/assign project
export async function saveProject(req, res) {
  try {
    const body = req.body;
    if (!body.projectId || !body.title) return res.status(400).json({ message: 'projectId and title are required' });
    // The guide and the team must belong to the caller's college (HA3).
    const guide = body.guideId ? await Faculty.findOne({ facultyId: body.guideId, collegeId: collegeQuery(req) }).select('name -_id').lean() : null;
    if (body.guideId && !guide) return res.status(400).json({ message: 'Guide not found in your college' });
    const team = Array.isArray(body.team) ? body.team.map(String) : [];
    if (team.length) {
      const known = await Student.countDocuments({ rollno: { $in: team }, collegeId: collegeQuery(req) });
      if (known !== new Set(team).size) return res.status(400).json({ message: 'Every team member must be a student of your college' });
    }
    const fields = {
      projectId: body.projectId,
      title: body.title,
      description: body.description || '',
      semesterId: body.semesterId || '',
      courseId: body.courseId || '',
      team,
      guideId: body.guideId || '',
      guideName: guide?.name || body.guideName || '',
      milestones: Array.isArray(body.milestones) ? body.milestones.filter((m) => m.title) : [],
      status: body.status === 'Completed' ? 'Completed' : 'Active',
      createdBy: req.user.identifier
    };
    const id = req.params.id || body._id;
    if (id && !mongoose.isValidObjectId(id)) return res.status(404).json({ message: 'Project not found' });
    const mine = await requestCollegeFilter(req, 'team');
    if (id) {
      // Editing: only a project of this college.
      const doc = await Project.findOneAndUpdate({ _id: id, ...mine }, { $set: fields }, { new: true, runValidators: true }).lean();
      if (!doc) return res.status(404).json({ message: 'Project not found' });
      return res.json(doc);
    }
    const existing = await Project.findOne({ projectId: fields.projectId }).select('collegeId -_id').lean();
    if (existing && !(await Project.exists({ projectId: fields.projectId, ...mine }))) {
      return res.status(409).json({ message: 'This project ID is already used', code: 'PROJECT_ID_TAKEN' });
    }
    const doc = await Project.findOneAndUpdate({ projectId: fields.projectId, ...mine }, { $set: fields, $setOnInsert: { collegeId: collegeOf(req) } }, {
      new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true
    }).lean();
    res.status(existing ? 200 : 201).json(doc);
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: 'This project ID is already used', code: 'PROJECT_ID_TAKEN' });
    sendError(res, error, 'Could not save project');
  }
}

// PUT /api/admin/projects/submissions/:id/review — guide feedback
export async function reviewSubmission(req, res) {
  try {
    const { feedback, status } = req.body;
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Submission not found' });
    // Only a submission of this college's project; a faculty member only for a
    // project they guide; an HOD only for their department's projects (HA3).
    const current = await ProjectSubmission.findById(req.params.id).select('projectId -_id').lean();
    const project = current && await Project.findOne({ projectId: current.projectId, ...await requestCollegeFilter(req, 'team') }).lean();
    const role = req.user.role;
    const allowed = project && (role === 'admin'
      || (role === 'faculty' && project.guideId === req.user.identifier)
      || (role === 'hod' && (!project.courseId || project.courseId === req.user.departmentId)));
    if (!allowed) return res.status(404).json({ message: 'Submission not found' });
    const doc = await ProjectSubmission.findByIdAndUpdate(req.params.id, {
      $set: {
        feedback: feedback || '',
        status: status === 'Reviewed' ? 'Reviewed' : 'Submitted',
        reviewedBy: req.user.identifier,
        reviewedAt: new Date()
      }
    }, { new: true, runValidators: true }).lean();
    if (!doc) return res.status(404).json({ message: 'Submission not found' });
    for (const rollno of doc.team || []) {
      await Notification.create({
        title: 'Project feedback received',
        message: `Your guide gave feedback on ${doc.milestoneTitle}.`,
        audience: 'student',
        recipient: rollno,
        category: 'request',
        link: '/student/projects',
        recordId: doc.projectId,
        collegeId: req.collegeId || req.user?.collegeId || 'MAIN',
        createdBy: req.user.identifier
      });
    }
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not review submission');
  }
}
