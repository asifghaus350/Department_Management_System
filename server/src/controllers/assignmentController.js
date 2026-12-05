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
import { sendError } from '../utils/crud.js';
import { uploadDir } from '../config/upload.js';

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
const endOfDay = (value) => new Date(value).setHours(23, 59, 59, 999);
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

async function teaches(facultyId, subjectId) {
  const [a, b] = await Promise.all([
    FacultySubject.exists({ facultyId, subjectId }),
    TeachingAllocation.exists({ facultyId, subjectId, status: 'Approved' })
  ]);
  return Boolean(a || b);
}

// The student's own assignment together with its master policy.
async function loadOwn(id, rollno) {
  if (!mongoose.isValidObjectId(id)) return null;
  const row = await Assignment.findOne({ _id: id, rollno });
  if (!row) return null;
  const master = row.facultyAssignmentId ? await FacultyAssignment.findById(row.facultyAssignmentId).lean() : null;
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
    graded: showMarks && row.gradedAt != null
  };
}

/* ---------------- Lists ---------------- */

export async function listAssignments(req, res) {
  try {
    if (req.user.role === 'student') {
      const rows = await Assignment.find({ rollno: req.user.identifier }).sort({ dueDate: 1, createdAt: -1 }).lean();
      const masters = await FacultyAssignment.find({ _id: { $in: rows.map((r) => r.facultyAssignmentId).filter(Boolean) } }).lean();
      const mMap = Object.fromEntries(masters.map((m) => [String(m._id), m]));
      const subjects = await Subject.find({ subjectId: { $in: rows.map((r) => r.subjectId) } }).select('subjectId name -_id').lean();
      const sMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s.name]));
      return res.json(rows.map((r) => ({ ...studentView(r, mMap[String(r.facultyAssignmentId)]), subjectName: sMap[r.subjectId] || r.subjectId })));
    }
    if (req.user.role === 'faculty') {
      const ids = (await FacultyAssignment.find({ createdBy: req.user.identifier }).select('_id').lean()).map((m) => m._id);
      return res.json(await Assignment.find({ facultyAssignmentId: { $in: ids } }).sort({ createdAt: -1 }).lean());
    }
    if (req.user.role === 'admin') return res.json(await Assignment.find().sort({ createdAt: -1 }).lean());
    res.status(403).json({ message: 'You do not have permission for this action' });
  } catch (error) {
    sendError(res, error, 'Could not fetch assignments');
  }
}

export async function listMasterAssignments(req, res) {
  try {
    if (!['faculty', 'admin'].includes(req.user.role)) return res.status(403).json({ message: 'You do not have permission for this action' });
    const query = req.user.role === 'faculty' ? { createdBy: req.user.identifier } : {};
    const masters = await FacultyAssignment.find(query).sort({ createdAt: -1 }).lean();
    const counts = await Assignment.aggregate([
      { $match: { facultyAssignmentId: { $in: masters.map((m) => m._id) } } },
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

export async function createAssignment(req, res) {
  try {
    const b = req.body;
    const { subjectId, assignmentName } = b;
    if (!subjectId || !String(assignmentName || '').trim()) {
      return res.status(400).json({ message: 'subjectId and assignmentName are required' });
    }
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });
    if (req.user.role === 'faculty' && !(await teaches(req.user.identifier, subjectId))) {
      return res.status(403).json({ message: 'You are not assigned to this subject' });
    }
    const types = (Array.isArray(b.acceptedTypes) ? b.acceptedTypes : String(b.acceptedTypes || '').split(','))
      .map((t) => String(t).trim().toLowerCase()).filter(Boolean).map((t) => (t.startsWith('.') ? t : `.${t}`))
      .filter((t) => ALLOWED_TYPES.includes(t));
    const maxSizeMb = Math.min(HARD_LIMIT_MB, Math.max(1, Number(b.maxSizeMb) || 10));
    if (b.allowLate && b.lateUntil && b.dueDate && new Date(b.lateUntil) < new Date(b.dueDate)) {
      return res.status(400).json({ message: 'Late submissions must close after the due date' });
    }

    const master = await FacultyAssignment.create({
      semesterId: subject.semesterId,
      subjectId,
      assignmentName: String(assignmentName).trim(),
      description: b.description,
      dueDate: b.dueDate ? new Date(b.dueDate) : undefined,
      section: String(b.section || '').trim(),
      acceptedTypes: types.length ? [...new Set(types)] : undefined,
      maxSizeMb,
      allowLate: Boolean(b.allowLate),
      lateUntil: b.allowLate && b.lateUntil ? new Date(b.lateUntil) : null,
      allowResubmission: b.allowResubmission !== false,
      maxMarks: Math.max(0, Number(b.maxMarks) || 0),
      createdBy: req.user.role === 'faculty' ? req.user.identifier : undefined
    });

    const studentQuery = { semesterId: subject.semesterId };
    if (master.section) studentQuery.section = master.section;
    if (subject.type === 'Elective') {
      studentQuery.rollno = { $in: await ElectiveRegistration.distinct('rollno', { subjectId, status: 'Approved' }) };
    }
    const students = await Student.find(studentQuery).select('rollno -_id').lean();
    if (students.length) {
      await Assignment.insertMany(students.map((student) => ({
        facultyAssignmentId: master._id,
        semesterId: subject.semesterId,
        rollno: student.rollno,
        subjectId,
        assignmentName: master.assignmentName,
        description: master.description,
        dueDate: master.dueDate,
        answer: '',
        completionStatus: 'Incomplete'
      })));
    }
    res.status(201).json({ ...master.toObject(), studentsAssigned: students.length });
  } catch (error) {
    sendError(res, error, 'Could not create assignment');
  }
}

async function ownMaster(req, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const query = { _id: id };
  if (req.user.role === 'faculty') query.createdBy = req.user.identifier;
  return FacultyAssignment.findOne(query);
}

// GET /api/assignments/master/:id/submissions
export async function masterSubmissions(req, res) {
  try {
    const master = await ownMaster(req, req.params.id);
    if (!master) return notFound(res);
    const rows = await Assignment.find({ facultyAssignmentId: master._id }).sort({ rollno: 1 }).lean();
    const students = await Student.find({ rollno: { $in: rows.map((r) => r.rollno) } }).select('rollno name section -_id').lean();
    const sMap = Object.fromEntries(students.map((s) => [s.rollno, s]));
    res.json({
      assignment: master,
      rows: rows.map((r) => ({
        _id: r._id,
        rollno: r.rollno,
        name: sMap[r.rollno]?.name || r.rollno,
        section: sMap[r.rollno]?.section || '',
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
    const row = await Assignment.findById(req.params.id);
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
      const own = await loadOwn(req.params.id, req.user.identifier);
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
    const query = { _id: req.params.id };
    if (req.user.role === 'faculty') {
      const mine = await FacultyAssignment.find({ createdBy: req.user.identifier }).select('_id').lean();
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
  const own = await loadOwn(req.params.id, req.user.identifier);
  if (!own) { notFound(res); return null; }
  if (!windowFor(own.policy).open) {
    res.status(403).json({ message: 'The submission deadline has passed' });
    return null;
  }
  if (own.row.submissionStatus === 'Submitted' && !own.policy.allowResubmission) {
    res.status(409).json({ message: 'This assignment is already submitted and resubmission is not allowed' });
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
    const drop = () => req.file && removeFile(`/uploads/${req.file.filename}`);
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
    const own = await loadOwn(req.params.id, req.user.identifier);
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
    await FacultyAssignment.deleteOne({ _id: master._id });
    await Assignment.deleteMany({ facultyAssignmentId: master._id });
    res.json({ message: 'Assignment deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete assignment');
  }
}
