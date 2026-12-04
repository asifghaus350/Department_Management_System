import fs from 'fs';
import path from 'path';
import { verifyToken } from '../middleware/auth.js';
import { uploadDir } from '../config/upload.js';
import Student from '../models/Student.js';
import Assignment from '../models/Assignment.js';
import StudyMaterial from '../models/StudyMaterial.js';
import ProfileChangeRequest from '../models/ProfileChangeRequest.js';
import { studentMaterialQuery } from './materialController.js';

const STAFF = ['admin', 'hod', 'dean', 'faculty'];
const REVIEWERS = ['admin', 'hod', 'dean'];

// <img> and <a href> cannot send an Authorization header, so the client
// appends ?token=... for file links. Both forms are accepted here.
function readUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  if (!token || typeof token !== 'string') return null;
  try {
    return verifyToken(token);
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

// Decides whether `user` may download `url` (/uploads/<name>).
export async function canAccessFile(user, url) {
  // Correction-request evidence is visible only to its owner and the reviewing office.
  const request = await ProfileChangeRequest.findOne({
    $or: [{ 'documents.file': url }, { field: 'photo', requestedValue: url }]
  }).lean();
  if (request) {
    if (String(request.userId) === String(user.id) && request.role === user.role) return true;
    return REVIEWERS.includes(user.role) && canReviewerSee(user, request);
  }

  if (user.role === 'student') {
    const student = await Student.findById(user.id).select('rollno photo semesterId courseId').lean();
    if (!student) return false;
    if (student.photo === url) return true;
    if (await Assignment.exists({
      rollno: student.rollno,
      $or: [{ submissionFile: url }, { draftFile: url }, { 'submissionHistory.file': url }]
    })) return true;
    // Same rule as the material list: enrolled subjects, published, own section.
    const material = await StudyMaterial.exists({ fileUrl: url, ...(await studentMaterialQuery(student.rollno)) });
    return !!material;
  }

  return STAFF.includes(user.role);
}

export async function serveUpload(req, res) {
  const name = path.basename(String(req.params.file || ''));
  if (!name || name !== req.params.file) return res.status(404).json({ message: 'File not found' });

  const user = readUser(req);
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
