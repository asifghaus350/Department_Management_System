import { endOfAcademicDay } from '../utils/academicTime.js';
import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import Assignment from '../models/Assignment.js';
import FacultyAssignment from '../models/FacultyAssignment.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import FacultySubject from '../models/FacultySubject.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';
import { collegeQuery, collegeIdQuery } from '../middleware/collegeScope.js';
import { enrolledSubjects } from '../utils/enrolment.js';
import { notifyStudents } from '../utils/notify.js';
import { sendError } from '../utils/crud.js';
import { uploadDir } from '../config/upload.js';
import { resolveRecipients, scopeFor, ALL_ASSIGNED } from '../services/assignmentScope.js';
import { emitSync } from '../realtime/index.js';

export const ALLOWED_TYPES = ['.pdf', '.doc', '.docx', '.txt', '.png', '.jpg', '.jpeg', '.zip', '.ppt', '.pptx', '.xls', '.xlsx'];
const HARD_LIMIT_MB = 25;

// Every type is let through here; the assignment's own policy is checked after upload.
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const safe = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e6)}-${safe}`);
  }
});
const uploadSubmission = multer({ storage, limits: { fileSize: HARD_LIMIT_MB * 1024 * 1024, files: 1 } });

const removeFile = (url) => {
  if (!url || !url.startsWith('/uploads/')) return;
  try {
    fs.unlinkSync(path.join(uploadDir, path.basename(url)));
  } catch {
    // Already removed — nothing to do.
  }
};
// End of the due day in the college time zone (B18).
const endOfDay = (value) => endOfAcademicDay(value);
const notFound = (res) => res.status(404).json({ message: 'Assignment not found' });
const newReceipt = () => `SUB-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 900 + 100)}`;

function policyOf(master, row) {
  return {
    acceptedTypes: master?.acceptedTypes?.length ? master.acceptedTypes : ['.pdf', '.doc', '.docx', '.zip'],
    maxSizeMb: master?.maxSizeMb || 10,
    allowLate: Boolean(master?.allowLate),
    lateUntil: master?.lateUntil || null,
    allowResubmission: master ? master.allowResubmission !== false : true,
    maxMarks: master?.maxMarks || 0,
    marksPublished: Boolean(master?.marksPublished),
    dueDate: master?.dueDate || row?.dueDate || null
  };
}

// Submission window: open until the end of the due date; late until lateUntil if allowed.
export function windowFor(policy, now = Date.now()) {
  const due = policy.dueDate ? endOfDay(policy.dueDate) : null;
  if (!due || now <= due) return { open: true, late: false, closesAt: due ? new Date(due) : null };
  if (policy.allowLate) {
    const lateEnd = policy.lateUntil ? endOfDay(policy.lateUntil) : null;
    if (!lateEnd || now <= lateEnd) return { open: true, late: true, closesAt: lateEnd ? new Date(lateEnd) : null };
    return { open: false, late: false, closesAt: new Date(lateEnd) };
  }
  return { open: false, late: false, closesAt: new Date(due) };
}

// Authorization now uses the full, effective teaching allocation — subject,
// semester, section / lab group and dates — not just a subject-level flag.
async function teaches(facultyId, subjectId, semesterId) {
  const scope = await scopeFor({ facultyId, subjectId, semesterId });
  return !scope.error;
}

// The student's own assignment together with its master policy.
async function loadOwn(req) {
  const id = req.params.id;
  if (!mongoose.isValidObjectId(id)) return null;
  const collegeId = collegeQuery(req);
  const row = await Assignment.findOne({ _id: id, rollno: req.user.identifier, collegeId });
  if (!row) return null;
  const master = row.facultyAssignmentId
    ? await FacultyAssignment.findOne({ _id: row.facultyAssignmentId, collegeId }).lean()
    : null;
  return { row, master, policy: policyOf(master, row) };
}

function studentView(row, master) {
  const policy = policyOf(master, row);
  const showMarks = policy.marksPublished;
  return {
    ...row,
    instructions: master?.description || row.description || '',
    policy,
    window: windowFor(policy),
    marks: showMarks ? row.marks : null,
    feedback: showMarks ? row.feedback : '',
    graded: showMarks && row.gradedAt != null,
    // Never leak evaluation metadata before marks are published: otherwise an
    // unpublished grade changes the student's query response and triggers a
    // real-time refresh that reveals grading activity.
    gradedAt: showMarks ? row.gradedAt : null,
    gradedBy: showMarks ? row.gradedBy : '',
    updatedAt: showMarks
      ? row.updatedAt
      : (row.submittedAt || row.draftSavedAt || row.createdAt || row.updatedAt)
  };
}

/* ---------------- Lists ---------------- */

// X6: recipients were fixed when the assignment was created, so a student who
// joined the section, lab group or semester afterwards never received it.
// When a student opens their assignments, every open, whole-scope assignment
// they now fall in is added for them. Hand-picked assignments, closed ones and
// those created before openScope existed are left as they are.
const ELIGIBLE_ENROLMENT = ['Active', 'Provisional'];
export async function syncLateRecipients(student) {
  if (!student?.rollno || !student.semesterId) return 0;
  if (!ELIGIBLE_ENROLMENT.includes(student.enrolmentStatus || 'Active')) return 0;
  if (student.enrolledOn && new Date(student.enrolledOn) > new Date()) return 0;
  const subjectIds = (await enrolledSubjects(student)).map((s) => s.subjectId);
  if (!subjectIds.length) return 0;
  const masters = await FacultyAssignment.find({
    openScope: true,
    collegeId: collegeIdQuery(student.collegeId),
    semesterId: student.semesterId,
    subjectId: { $in: subjectIds }
  }).lean();
  if (!masters.length) return 0;
  const have = new Set((await Assignment.find({ rollno: student.rollno, facultyAssignmentId: { $in: masters.map((m) => m._id) } })
    .select('facultyAssignmentId -_id').lean()).map((r) => String(r.facultyAssignmentId)));
  const fits = (list, value) => !list?.length || list.includes(String(value || ''));
  let added = 0;
  for (const master of masters) {
    if (have.has(String(master._id))) continue;
    if (!fits(master.sections, student.section) || !fits(master.labGroups, student.labGroup)) continue;
    if (!fits(master.courseIds, student.courseId)) continue;
    if (master.batch && master.batch !== String(student.session || '')) continue;
    if (!windowFor(policyOf(master)).open) continue;
    const result = await Assignment.updateOne(
      { rollno: student.rollno, facultyAssignmentId: master._id },
      {
        $setOnInsert: {
          collegeId: master.collegeId,
          semesterId: master.semesterId,
          subjectId: master.subjectId,
          section: student.section || '',
          labGroup: student.labGroup || '',
          courseId: student.courseId || '',
          batch: student.session || '',
          assignmentName: master.assignmentName,
          description: master.description,
          dueDate: master.dueDate,
          answer: '',
          completionStatus: 'Incomplete'
        }
      },
      { upsert: true }
    ).catch((error) => (error.code === 11000 ? { upsertedCount: 0 } : Promise.reject(error)));
    if (result.upsertedCount) added += 1;
  }
  return added;
}

export async function listAssignments(req, res) {
  try {
    if (!req.collegeId) return res.status(403).json({ message: 'College context required' });
    const collegeId = collegeQuery(req);
    if (req.user.role === 'student') {
      const me = await Student.findOne({ rollno: req.user.identifier, collegeId }).select('-password').lean();
      if (me) await syncLateRecipients(me);
      const rows = await Assignment.find({ rollno: req.user.identifier, collegeId }).sort({ dueDate: 1, createdAt: -1 }).lean();
      const masters = await FacultyAssignment.find({ _id: { $in: rows.map((r) => r.facultyAssignmentId).filter(Boolean) }, collegeId }).lean();
      const mMap = Object.fromEntries(masters.map((m) => [String(m._id), m]));
      const subjects = await Subject.find({ subjectId: { $in: rows.map((r) => r.subjectId) } }).select('subjectId name -_id').lean();
      const sMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
      return res.json(rows.map((r) => ({ ...studentView(r, mMap[String(r.facultyAssignmentId)]), subjectName: sMap[r.subjectId] || r.subjectId })));
    }
    if (req.user.role === 'faculty') {
      const ids = (await FacultyAssignment.find({ createdBy: req.user.identifier, collegeId }).select('_id').lean()).map((m) => m._id);
      return res.json(await Assignment.find({ facultyAssignmentId: { $in: ids }, collegeId }).sort({ createdAt: -1 }).lean());
    }
    if (req.user.role === 'admin') {
      return res.json(await Assignment.find({ collegeId }).sort({ createdAt: -1 }).lean());
    }
    res.status(403).json({ message: 'You do not have permission for this action' });
  } catch (error) {
    sendError(res, error, 'Could not fetch assignments');
  }
}

export async function listMasterAssignments(req, res) {
  try {
    if (!['faculty', 'admin'].includes(req.user.role)) return res.status(403).json({ message: 'You do not have permission for this action' });
    const query = { collegeId: collegeQuery(req) };
    if (req.user.role === 'faculty') query.createdBy = req.user.identifier;
    const masters = await FacultyAssignment.find(query).sort({ createdAt: -1 }).lean();
    const counts = await Assignment.aggregate([
      { $match: { facultyAssignmentId: { $in: masters.map((m) => m._id) }, collegeId: query.collegeId } },
      {
        $group: {
          _id: '$facultyAssignmentId',
          total: { $sum: 1 },
          submitted: { $sum: { $cond: [{ $eq: ['$submissionStatus', 'Submitted'] }, 1, 0] } },
          late: { $sum: { $cond: ['$late', 1, 0] } },
          graded: { $sum: { $cond: [{ $ne: ['$gradedAt', null] }, 1, 0] } }
        }
      }
    ]);
    const cMap = Object.fromEntries(counts.map((c) => [String(c._id), c]));
    res.json(masters.map((m) => ({ ...m, counts: cMap[String(m._id)] || { total: 0, submitted: 0, late: 0, graded: 0 } })));
  } catch (error) {
    sendError(res, error, 'Could not fetch assignments');
  }
}

/* ---------------- Faculty: create, review, grade ---------------- */

// Reusable request parsing + validation shared by preview and creation.
function parsePolicy(b) {
  const types = (Array.isArray(b.acceptedTypes) ? b.acceptedTypes : String(b.acceptedTypes || '').split(','))
    .map((t) => String(t).trim().toLowerCase()).filter(Boolean).map((t) => (t.startsWith('.') ? t : `.${t}`))
    .filter((t) => ALLOWED_TYPES.includes(t));
  const maxSizeMb = Math.min(HARD_LIMIT_MB, Math.max(1, Number(b.maxSizeMb) || 10));
  const problems = [];
  if (b.acceptedTypes !== undefined && !types.length) problems.push('Select at least one accepted file type');
  if (b.allowLate && b.lateUntil && b.dueDate && new Date(b.lateUntil) < new Date(b.dueDate)) {
    problems.push('Late submissions must close after the due date');
  }
  if (b.dueDate && Number.isNaN(new Date(b.dueDate).getTime())) problems.push('Enter a valid due date');
  return {
    problems,
    policy: {
      types: types.length ? [...new Set(types)] : ['.pdf', '.doc', '.docx', '.zip'],
      maxSizeMb,
      allowLate: Boolean(b.allowLate),
      lateUntil: b.allowLate && b.lateUntil ? new Date(b.lateUntil) : null,
      allowResubmission: b.allowResubmission !== false,
      maxMarks: Math.max(0, Number(b.maxMarks) || 0),
      dueDate: b.dueDate ? new Date(b.dueDate) : undefined
    }
  };
}

async function scopeFromRequest(req, b, subject) {
  if (req.user.role !== 'faculty') return null;
  return resolveRecipients({
    facultyId: req.user.identifier,
    collegeId: req.collegeId,
    subjectId: subject.subjectId,
    semesterId: subject.semesterId,
    section: b.section,
    labGroup: b.labGroup,
    batch: b.batch,
    rollnos: b.rollnos,
    isElective: subject.type === 'Elective'
  });
}

// GET /api/faculty/assignment-scope — authorized subjects, sections and lab groups.
export async function assignmentScope(req, res) {
  try {
    const allocations = await TeachingAllocation.find({
      facultyId: req.user.identifier, status: 'Approved'
    }).lean();
    const now = new Date();
    const effective = allocations.filter((a) => (!a.startDate || new Date(a.startDate) <= now)
      && (!a.endDate || new Date(a.endDate) >= now));
    const subjectIds = [...new Set(effective.map((a) => a.subjectId))];
    const subjects = await Subject.find({ subjectId: { $in: subjectIds } }).lean();
    const byId = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    res.json(effective.map((a) => ({
      subjectId: a.subjectId,
      subjectName: byId[a.subjectId]?.name || a.subjectName || a.subjectId,
      semesterId: a.semesterId,
      courseId: a.courseId,
      batch: a.batch || '',
      section: a.section || '',
      labGroup: a.labGroup || ''
    })));
  } catch (error) {
    sendError(res, error, 'Could not load your teaching scope');
  }
}

// POST /api/assignments/preview — same resolver as creation, no records written.
export async function previewAssignment(req, res) {
  try {
    const b = req.body;
    const subject = await Subject.findOne({ subjectId: b.subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    const scoped = req.user.role === 'faculty'
      ? await scopeFromRequest(req, b, subject)
      : null;
    if (scoped?.error) return res.status(scoped.error.status).json({ message: scoped.error.message });
    const { problems } = parsePolicy(b);
    if (problems.length) return res.status(400).json({ message: problems.join('; ') });
    if (!scoped && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'You do not have permission for this action' });
    }
    const students = scoped?.students || [];
    res.json({
      subjectId: subject.subjectId,
      subjectName: subject.name,
      semesterId: subject.semesterId,
      sections: scoped?.sections || [],
      labGroups: scoped?.labGroups || [],
      scopeSource: scoped?.source || 'admin',
      eligibleCount: students.length,
      students: students.map((s) => ({
        rollno: s.rollno, name: s.name, section: s.section || '',
        labGroup: s.labGroup || '', courseId: s.courseId || '', batch: s.session || ''
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not preview recipients');
  }
}

export async function createAssignment(req, res) {
  try {
    const b = req.body;
    const { subjectId, assignmentName } = b;
    if (!subjectId || !String(assignmentName || '').trim()) {
      return res.status(400).json({ message: 'subjectId and assignmentName are required' });
    }
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });

    // Faculty authorization and recipient resolution — the SAME logic used by preview.
    const scoped = req.user.role === 'faculty'
      ? await scopeFromRequest(req, b, subject)
      : null;
    if (scoped?.error) return res.status(scoped.error.status).json({ message: scoped.error.message });
    if (!scoped && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'You do not have permission for this action' });
    }

    const { problems, policy } = parsePolicy(b);
    if (problems.length) return res.status(400).json({ message: problems.join('; ') });
    const students = scoped?.students || [];
    if (!students.length) {
      return res.status(400).json({ message: 'No eligible students were found for the selected scope. Check the section / lab group and enrollment status.' });
    }

    // Double-click / network retry guard: identical request within 60 seconds.
    if (b.requestId) {
      const duplicate = await FacultyAssignment.findOne({ requestId: String(b.requestId), collegeId: collegeQuery(req) }).lean();
      if (duplicate) {
        const count = await Assignment.countDocuments({ facultyAssignmentId: duplicate._id });
        return res.status(409).json({ message: 'Assignment already created', assignmentId: duplicate._id, studentsAssigned: count, duplicate: true });
      }
    } else {
      const recent = await FacultyAssignment.findOne({
        createdBy: req.user.identifier,
        collegeId: collegeQuery(req),
        subjectId,
        assignmentName: String(assignmentName).trim(),
        createdAt: { $gte: new Date(Date.now() - 60000) }
      }).lean();
      if (recent) {
        const count = await Assignment.countDocuments({ facultyAssignmentId: recent._id });
        return res.status(409).json({ message: 'Assignment already created', assignmentId: recent._id, studentsAssigned: count, duplicate: true });
      }
    }

    const sectionValue = scoped && !scoped.sectionless && scoped.sections.length === 1
      ? scoped.sections[0]
      : String(b.section || '').trim();
    const master = await FacultyAssignment.create({
      collegeId: req.collegeId,
      semesterId: subject.semesterId,
      subjectId,
      assignmentName: String(assignmentName).trim(),
      description: b.description,
      dueDate: policy.dueDate,
      section: sectionValue === ALL_ASSIGNED ? '' : sectionValue,
      sections: scoped?.sections || [],
      labGroup: scoped?.labGroups?.length === 1 ? scoped.labGroups[0] : String(b.labGroup || '').trim(),
      labGroups: scoped?.labGroups || [],
      batch: String(b.batch || '').trim(),
      courseId: scoped?.courseIds?.[0] || '',
      scopeSource: scoped?.source || 'admin',
      // A hand-picked list of students is not extended to later arrivals (X6).
      openScope: Boolean(scoped) && !(Array.isArray(b.rollnos) ? b.rollnos.length : String(b.rollnos || '').trim()),
      courseIds: scoped?.courseIds || [],
      requestId: b.requestId ? String(b.requestId) : '',
      acceptedTypes: policy.types,
      maxSizeMb: policy.maxSizeMb,
      allowLate: policy.allowLate,
      lateUntil: policy.lateUntil,
      allowResubmission: policy.allowResubmission,
      maxMarks: policy.maxMarks,
      createdBy: req.user.role === 'faculty' ? req.user.identifier : undefined
    });

    // One write per recipient, de-duplicated by the resolver; a failure rolls
    // back the master so no orphaned assignment is left behind.
    try {
      await Assignment.insertMany(students.map((student) => ({
        facultyAssignmentId: master._id,
        collegeId: master.collegeId,
        semesterId: subject.semesterId,
        rollno: student.rollno,
        subjectId,
        section: student.section || '',
        labGroup: student.labGroup || '',
        courseId: student.courseId || '',
        batch: student.session || '',
        assignmentName: master.assignmentName,
        description: master.description,
        dueDate: master.dueDate,
        answer: '',
        completionStatus: 'Incomplete'
      })));
    } catch (writeError) {
      await FacultyAssignment.deleteOne({ _id: master._id });
      throw writeError;
    }
    // X12: students are told about a new assignment.
    await notifyStudents(students.map((s) => s.rollno), {
      title: `New assignment: ${master.assignmentName}`,
      message: `${subject.name || subjectId}: "${master.assignmentName}"${master.dueDate ? ` is due on ${new Date(master.dueDate).toLocaleDateString('en-IN')}` : ' has been set'}.`,
      link: '/student/assignments', recordId: String(master._id),
      createdBy: req.user.identifier, collegeId: master.collegeId
    });
    emitSync('assignment.created', {
      users: [master.createdBy || req.user.identifier, ...students.map((s) => s.rollno)]
    }, { resourceId: master._id, version: 1 });
    res.status(201).json({ ...master.toObject(), studentsAssigned: students.length });
  } catch (error) {
    sendError(res, error, 'Could not create assignment');
  }
}

async function ownMaster(req, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const query = { _id: id, collegeId: collegeQuery(req) };
  if (req.user.role === 'faculty') query.createdBy = req.user.identifier;
  return FacultyAssignment.findOne(query);
}

// GET /api/assignments/master/:id/submissions
export async function masterSubmissions(req, res) {
  try {
    const master = await ownMaster(req, req.params.id);
    if (!master) return notFound(res);
    const rows = await Assignment.find({ facultyAssignmentId: master._id, collegeId: collegeQuery(req) }).sort({ rollno: 1 }).lean();
    const students = await Student.find({ rollno: { $in: rows.map((r) => r.rollno) } })
      .select('rollno name courseId session semesterId section labGroup enrolmentStatus -_id').lean();
    const sMap = Object.fromEntries(students.map((s) => [s.rollno, s]));
    const submitted = rows.filter((r) => r.submissionStatus === 'Submitted').length;
    res.json({
      assignment: master,
      counts: {
        total: rows.length,
        submitted,
        pending: rows.length - submitted,
        late: rows.filter((r) => r.late).length,
        graded: rows.filter((r) => r.gradedAt != null).length
      },
      rows: rows.map((r) => ({
        _id: r._id,
        rollno: r.rollno,
        name: sMap[r.rollno]?.name || r.rollno,
        courseId: sMap[r.rollno]?.courseId || r.courseId || '',
        batch: sMap[r.rollno]?.session || r.batch || '',
        semesterId: sMap[r.rollno]?.semesterId || r.semesterId || '',
        section: sMap[r.rollno]?.section || r.section || '',
        labGroup: sMap[r.rollno]?.labGroup || r.labGroup || '',
        enrollmentStatus: sMap[r.rollno]?.enrolmentStatus || '',
        submissionStatus: r.submissionStatus || (r.submittedAt ? 'Submitted' : 'Not started'),
        submittedAt: r.submittedAt,
        late: r.late,
        attempts: r.attempts || 0,
        receiptNo: r.receiptNo,
        answer: r.answer,
        submissionFile: r.submissionFile,
        submissionName: r.submissionName,
        marks: r.marks,
        feedback: r.feedback,
        gradedAt: r.gradedAt
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not load submissions');
  }
}

// PUT /api/assignments/:id/grade { marks, feedback }
export async function gradeSubmission(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFound(res);
    const row = await Assignment.findOne({ _id: req.params.id, collegeId: collegeQuery(req) });
    if (!row) return notFound(res);
    const master = await ownMaster(req, row.facultyAssignmentId);
    if (!master) return notFound(res);
    if (row.submissionStatus !== 'Submitted') return res.status(409).json({ message: 'Only submitted work can be graded' });
    const feedback = String(req.body.feedback || '').trim();
    let marks = null;
    if (req.body.marks !== '' && req.body.marks !== null && req.body.marks !== undefined) {
      marks = Number(req.body.marks);
      if (!Number.isFinite(marks) || marks < 0 || (master.maxMarks && marks > master.maxMarks)) {
        return res.status(400).json({ message: `Marks must be between 0 and ${master.maxMarks || 'the maximum'}` });
      }
    }
    if (marks === null && !feedback) return res.status(400).json({ message: 'Give marks or feedback' });
    row.marks = marks;
    row.feedback = feedback;
    row.gradedBy = req.user.identifier;
    row.gradedAt = new Date();
    await row.save();
    emitSync('assignment.evaluated', { users: [row.rollno] }, { resourceId: row._id, version: 1 });
    res.json(row);
  } catch (error) {
    sendError(res, error, 'Could not save grade');
  }
}

// PUT /api/assignments/master/:id/publish { published }
export async function publishAssignmentMarks(req, res) {
  try {
    const master = await ownMaster(req, req.params.id);
    if (!master) return notFound(res);
    master.marksPublished = Boolean(req.body.published);
    await master.save();
    const recipients = (await Assignment.find({ facultyAssignmentId: master._id })
      .select('rollno -_id').lean()).map((row) => row.rollno);
    if (master.marksPublished) {
      // X12: students are told their marks are visible.
      await notifyStudents(recipients, {
        title: `Marks published: ${master.assignmentName}`,
        message: `Marks and feedback for "${master.assignmentName}" are now visible.`,
        link: '/student/assignments', recordId: String(master._id),
        createdBy: req.user.identifier, collegeId: master.collegeId
      });
    }
    emitSync('assignment.published', {
      users: [master.createdBy || req.user.identifier, ...recipients]
    }, { resourceId: master._id, version: Date.now() });
    res.json(master);
  } catch (error) {
    sendError(res, error, 'Could not publish marks');
  }
}

/* ---------------- Student: draft, attachment, final submit ---------------- */

// PUT /api/assignments/:id — student saves a draft answer; faculty/admin can update status.
export async function updateAssignment(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFound(res);
    if (req.user.role === 'student') {
      const own = await loadOwn(req);
      if (!own) return notFound(res);
      const { row, policy } = own;
      if (!windowFor(policy).open) return res.status(403).json({ message: 'The submission deadline has passed' });
      if (row.submissionStatus === 'Submitted' && !policy.allowResubmission) {
        return res.status(409).json({ message: 'This assignment is already submitted and resubmission is not allowed' });
      }
      row.draftAnswer = String(req.body.answer ?? req.body.draftAnswer ?? '').slice(0, 20000);
      row.draftSavedAt = new Date();
      if (row.submissionStatus !== 'Submitted') row.submissionStatus = 'Draft';
      await row.save();
      return res.json(studentView(row.toObject(), own.master));
    }

    const { answer, completionStatus } = req.body;
    const query = { _id: req.params.id, collegeId: collegeQuery(req) };
    if (req.user.role === 'faculty') {
      const mine = await FacultyAssignment.find({ createdBy: req.user.identifier, collegeId: query.collegeId }).select('_id').lean();
      query.facultyAssignmentId = { $in: mine.map((m) => m._id) };
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ message: 'You do not have permission for this action' });
    }
    const doc = await Assignment.findOneAndUpdate(
      query,
      { ...(answer !== undefined ? { answer } : {}), ...(completionStatus !== undefined ? { completionStatus } : {}) },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return notFound(res);
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update assignment');
  }
}

// Checks an uploaded file against the assignment policy; returns an error message or ''.
function checkFile(file, policy) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!policy.acceptedTypes.includes(ext)) return `Only ${policy.acceptedTypes.join(', ')} files are accepted`;
  if (file.size > policy.maxSizeMb * 1024 * 1024) return `File is larger than ${policy.maxSizeMb} MB`;
  if (!file.size || !fs.existsSync(path.join(uploadDir, file.filename))) return 'The upload failed. Please try again.';
  return '';
}

// Puts a freshly uploaded file in the draft slot (replacing the previous draft file).
async function setDraftFile(own, file) {
  const { row } = own;
  const previous = row.draftFile;
  row.draftFile = `/uploads/${file.filename}`;
  row.draftFileName = file.originalname;
  row.draftFileSize = file.size;
  row.draftSavedAt = new Date();
  if (row.submissionStatus !== 'Submitted') row.submissionStatus = 'Draft';
  await row.save();
  const kept = previous === row.submissionFile || (row.submissionHistory || []).some((h) => h.file === previous);
  if (previous && !kept) removeFile(previous);
}

async function guardStudentWrite(req, res) {
  const own = await loadOwn(req);
  if (!own) { notFound(res); return null; }
  if (!windowFor(own.policy).open) {
    res.status(403).json({ message: 'The submission deadline has passed' });
    return null;
  }
  if (own.row.submissionStatus === 'Submitted' && !own.policy.allowResubmission) {
    res.status(409).json({ message: 'This assignment is already submitted and resubmission is not allowed' });
    return null;
  }
  // Graded work is final (B8): replacing it would leave the old marks and
  // feedback shown against a submission the teacher never saw.
  if (own.row.gradedAt != null) {
    res.status(409).json({ message: 'This assignment has been graded and can no longer be changed', code: 'ALREADY_GRADED' });
    return null;
  }
  return own;
}

// POST /api/assignments/:id/attachment (multipart "file") — replace the draft attachment.
export const uploadDraftAttachment = [
  uploadSubmission.single('file'),
  async (req, res) => {
    const drop = () => req.file && removeFile(`/uploads/${req.file.filename}`);
    try {
      if (!req.file) return res.status(400).json({ message: 'Choose a file to upload' });
      const own = await guardStudentWrite(req, res);
      if (!own) return drop();
      const problem = checkFile(req.file, own.policy);
      if (problem) {
        drop();
        return res.status(400).json({ message: problem });
      }
      await setDraftFile(own, req.file);
      res.json(studentView(own.row.toObject(), own.master));
    } catch (error) {
      drop();
      sendError(res, error, 'Could not upload the file');
    }
  }
];

// DELETE /api/assignments/:id/attachment — remove the draft attachment.
export async function removeDraftAttachment(req, res) {
  try {
    const own = await guardStudentWrite(req, res);
    if (!own) return;
    const { row } = own;
    const previous = row.draftFile;
    row.draftFile = '';
    row.draftFileName = '';
    row.draftFileSize = 0;
    await row.save();
    if (previous && previous !== row.submissionFile && !(row.submissionHistory || []).some((h) => h.file === previous)) removeFile(previous);
    res.json(studentView(row.toObject(), own.master));
  } catch (error) {
    sendError(res, error, 'Could not remove the file');
  }
}

// POST /api/assignments/:id/submit — final submit of the draft (an optional "file" is
// first stored as the draft attachment). Only a successful submit is marked submitted.
export const submitAssignmentFile = [
  uploadSubmission.single('file'),
  async (req, res) => {
    // Once the submission is saved the uploaded file belongs to it: nothing
    // after that point may delete it, even if a later step fails.
    let saved = false;
    const drop = () => !saved && req.file && removeFile(`/uploads/${req.file.filename}`);
    try {
      const own = await guardStudentWrite(req, res);
      if (!own) return drop();
      const { row, policy } = own;
      if (req.file) {
        const problem = checkFile(req.file, policy);
        if (problem) {
          drop();
          return res.status(400).json({ message: problem });
        }
        await setDraftFile(own, req.file);
      }
      if (req.body?.answer !== undefined) row.draftAnswer = String(req.body.answer).slice(0, 20000);
      const hasFile = row.draftFile && fs.existsSync(path.join(uploadDir, path.basename(row.draftFile)));
      if (row.draftFile && !hasFile) {
        return res.status(400).json({ message: 'Your attachment is missing. Upload it again before submitting.' });
      }
      if (!hasFile && !String(row.draftAnswer || '').trim()) {
        return res.status(400).json({ message: 'Add an answer or attach a file before submitting' });
      }

      const window = windowFor(policy);
      const submittedAt = new Date();
      const receiptNo = newReceipt();
      row.submissionFile = hasFile ? row.draftFile : '';
      row.submissionName = hasFile ? row.draftFileName : '';
      row.answer = row.draftAnswer;
      row.submittedAt = submittedAt;
      row.receiptNo = receiptNo;
      row.late = window.late;
      row.attempts = (row.attempts || 0) + 1;
      row.submissionStatus = 'Submitted';
      row.completionStatus = 'Complete';
      row.submissionHistory.push({ receiptNo, file: row.submissionFile, fileName: row.submissionName, submittedAt, late: window.late });
      await row.save();
      saved = true;
      // Legacy rows may have no master assignment; the submission still stands.
      emitSync('assignment.submitted', {
        users: [own.master?.createdBy || req.user.identifier]
      }, { resourceId: row._id, version: row.attempts });
      res.json({
        ...studentView(row.toObject(), own.master),
        receipt: { receiptNo, submittedAt, late: window.late, attempt: row.attempts, fileName: row.submissionName }
      });
    } catch (error) {
      drop();
      sendError(res, error, 'Could not submit assignment');
    }
  }
];

// GET /api/assignments/:id/receipt — the student's own submission receipt.
export async function assignmentReceipt(req, res) {
  try {
    const own = await loadOwn(req);
    if (!own || !own.row.receiptNo) return notFound(res);
    const student = await Student.findOne({ rollno: req.user.identifier }).select('rollno name -_id').lean();
    const { row } = own;
    res.json({
      receiptNo: row.receiptNo,
      student,
      assignmentName: row.assignmentName,
      subjectId: row.subjectId,
      submittedAt: row.submittedAt,
      late: row.late,
      attempt: row.attempts,
      fileName: row.submissionName,
      dueDate: own.policy.dueDate
    });
  } catch (error) {
    sendError(res, error, 'Could not load receipt');
  }
}

export async function removeAssignment(req, res) {
  try {
    const master = await ownMaster(req, req.params.id);
    if (!master) return notFound(res);
    const recipients = (await Assignment.find({ facultyAssignmentId: master._id })
      .select('rollno -_id').lean()).map((row) => row.rollno);
    await FacultyAssignment.deleteOne({ _id: master._id });
    await Assignment.deleteMany({ facultyAssignmentId: master._id });
    emitSync('assignment.deleted', {
      users: [master.createdBy || req.user.identifier, ...recipients]
    }, { resourceId: master._id, version: Date.now() });
    res.json({ message: 'Assignment deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete assignment');
  }
}
