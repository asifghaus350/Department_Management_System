import fs from 'fs';
import path from 'path';
import { verifyToken, liveUser } from '../middleware/auth.js';
import { uploadDir } from '../config/upload.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import Hod from '../models/Hod.js';
import Dean from '../models/Dean.js';
import Admin from '../models/Admin.js';
import Assignment from '../models/Assignment.js';
import StudyMaterial from '../models/StudyMaterial.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import AdmitCardCorrection from '../models/AdmitCardCorrection.js';
import ProjectSubmission from '../models/ProjectSubmission.js';
import Project from '../models/Project.js';
import Announcement from '../models/Announcement.js';
import { canTeach } from '../services/teachingScope.js';
import { studentMaterialQuery, isMaterialVisible } from './materialController.js';
import { audienceFilter } from './announcementController.js';

const REVIEWERS = ['admin', 'hod', 'dean'];

// <img> and <a href> cannot send an Authorization header, so the client
// appends ?token=... for file links. Both forms are accepted here.
// The account is checked live (B22), like every other request: a suspended
// or deactivated account, or a role that was revoked, stops working at once
// instead of keeping file access until the token expires.
async function readUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  if (!token || typeof token !== 'string') return null;
  try {
    return await liveUser(verifyToken(token));
  } catch {
    return null;
  }
}

async function canReviewerSee(user, request) {
  if (user.role === 'admin') return true;
  if (user.role === 'hod') return !!request.departmentId && request.departmentId === user.departmentId;
  if (user.role === 'dean') return !!request.schoolId && request.schoolId === user.schoolId;
  return false;
}

const ownsAssignment = (url) => ({
  $or: [{ submissionFile: url }, { draftFile: url }, { 'submissionHistory.file': url }]
});

// Decides whether `user` may download `url` (/uploads/<name>).
// Every branch is tied to a concrete record; there is no blanket staff allow.
export async function canAccessFile(user, url) {
  // A college-scoped login never opens an attachment owned by another college.
  if (user.collegeId && user.collegeId !== 'MAIN') {
    const foreign = await Student.exists({ photo: url, collegeId: { $nin: [user.collegeId, '', null] } });
    if (foreign) return false;
  }
  // Correction-request evidence is visible only to its owner and the reviewing office.
  const request = await ProfileChangeRequest.findOne({
    $or: [{ 'documents.file': url }, { field: 'photo', requestedValue: url }]
  }).lean();
  if (request) {
    if (String(request.userId) === String(user.id) && request.role === user.role) return true;
    return REVIEWERS.includes(user.role) && canReviewerSee(user, request);
  }

  // Exam-cell evidence: the owner and the Exam Cell / admin may open it.
  const admitCorrection = await AdmitCardCorrection.findOne({ document: url }).select('rollno -_id').lean();
  if (admitCorrection) {
    if (user.role === 'student') return admitCorrection.rollno === user.identifier;
    return ['admin', 'examCell'].includes(user.role);
  }

  // Project files: the team, its guide and the academic leadership.
  const projectFile = await ProjectSubmission.findOne({ file: url }).select('team submittedBy projectId -_id').lean();
  if (projectFile) {
    if (user.role === 'student') {
      return (projectFile.team || []).includes(user.identifier) || projectFile.submittedBy === user.identifier;
    }
    if (user.role === 'faculty') {
      const project = await Project.findOne({ projectId: projectFile.projectId }).select('guideId -_id').lean();
      return project?.guideId === user.identifier;
    }
    return ['admin', 'hod', 'dean'].includes(user.role);
  }

  // Notices: only recipients of the audience-targeted notice can read attachments.
  const notice = await Announcement.findOne({ 'attachments.file': url, ...(await audienceFilter(user)) }).select('_id -_id').lean();
  if (notice) return true;

  const assignment = await Assignment.findOne(ownsAssignment(url)).select('rollno subjectId -_id').lean();
  if (assignment) {
    if (user.role === 'student') return assignment.rollno === user.identifier;
    if (user.role === 'faculty') {
      const authority = await canTeach(user, assignment.subjectId, { collegeId: user.collegeId });
      return Boolean(authority.allowed);
    }
    if (user.role === 'hod') {
      const student = await Student.findOne({ rollno: assignment.rollno }).select('courseId -_id').lean();
      return student?.courseId === user.departmentId;
    }
    return ['admin', 'dean'].includes(user.role);
  }

  const material = await StudyMaterial.findOne({ fileUrl: url }).select('facultyId courseId subjectId -_id').lean();
  if (material) {
    if (user.role === 'student') {
      const fileMaterial = await StudyMaterial.findOne({ fileUrl: url, ...(await studentMaterialQuery(user.identifier)) }).lean();
      if (!fileMaterial) return false;
      const fileStudent = await Student.findOne({ rollno: user.identifier }).select('rollno courseId schoolId collegeId semesterId section labGroup enrolmentStatus -_id').lean();
      return Boolean(fileStudent && await isMaterialVisible(fileMaterial, fileStudent));
    }
    if (user.role === 'faculty') return material.facultyId === user.identifier;
    if (user.role === 'hod') return material.courseId === user.departmentId;
    return ['admin', 'dean'].includes(user.role);
  }

  // Every account may open its own profile photo.
  const OWN_PHOTO_MODELS = { student: Student, faculty: Faculty, hod: Hod, dean: Dean, admin: Admin };
  const AccountModel = OWN_PHOTO_MODELS[user.role];
  if (AccountModel && user.id) {
    const account = await AccountModel.findById(user.id).select('photo -_id').lean();
    if (account?.photo === url) return true;
  }
  // A named file with no owning record is never served to staff either.
  return false;
}

export async function serveUpload(req, res) {
  const name = path.basename(String(req.params.file || ''));
  if (!name || name !== req.params.file) return res.status(404).json({ message: 'File not found' });

  const user = await readUser(req);
  if (!user) return res.status(401).json({ message: 'Authentication required' });

  try {
    const url = `/uploads/${name}`;
    // Deny and "missing" look the same, so file names cannot be probed.
    if (!(await canAccessFile(user, url))) return res.status(404).json({ message: 'File not found' });

    const full = path.join(uploadDir, name);
    if (!fs.existsSync(full)) return res.status(404).json({ message: 'File not found' });
    res.set({ 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(full);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Could not open file' });
  }
}
