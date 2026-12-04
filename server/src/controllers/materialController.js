import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import StudyMaterial from '../models/StudyMaterial.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import FacultySubject from '../models/FacultySubject.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import { sendError } from '../utils/crud.js';
import { uploadMaterial, uploadDir } from '../config/upload.js';
import { enrolledSubjects } from '../utils/enrolment.js';

const KINDS = ['Notes', 'Syllabus', 'Link', 'Reference', 'File'];
const isHttp = (value) => /^https?:\/\/\S+$/i.test(String(value || '').trim());
const discard = (file) => file && fs.unlink(path.join(uploadDir, file.filename), () => {});

// What a student may see: published material of their enrolled subjects (and
// section), plus published general material of their department.
export async function studentMaterialQuery(rollno) {
  const student = await Student.findOne({ rollno }).select('rollno semesterId courseId section -_id').lean();
  if (!student) return { _id: null };
  const subjects = await enrolledSubjects(student);
  return {
    published: { $ne: false },
    section: { $in: ['', null, student.section || ''] },
    $or: [
      { subjectId: { $in: subjects.map((s) => s.subjectId) } },
      { subjectId: { $in: ['', null] }, courseId: student.courseId || '__none__' }
    ]
  };
}

async function teaches(facultyId, subjectId) {
  const [a, b] = await Promise.all([
    FacultySubject.exists({ facultyId, subjectId }),
    TeachingAllocation.exists({ facultyId, subjectId, status: 'Approved' })
  ]);
  return Boolean(a || b);
}

// GET /api/materials
export async function listMaterials(req, res) {
  try {
    if (req.user.role === 'student') {
      const query = await studentMaterialQuery(req.user.identifier);
      if (req.query.subjectId) query.subjectId = req.query.subjectId;
      const rows = await StudyMaterial.find(query).sort({ subjectId: 1, createdAt: -1 }).lean();
      // The official syllabus link of each enrolled subject is listed too.
      const student = await Student.findOne({ rollno: req.user.identifier }).select('rollno semesterId -_id').lean();
      const syllabi = (await enrolledSubjects(student))
        .filter((s) => s.syllabusUrl && (!req.query.subjectId || s.subjectId === req.query.subjectId))
        .map((s) => ({
          _id: `syllabus-${s.subjectId}`,
          kind: 'Syllabus',
          title: `${s.name} — syllabus`,
          subjectId: s.subjectId,
          subjectName: s.name,
          linkUrl: s.syllabusUrl,
          facultyName: 'Department',
          official: true
        }));
      return res.json([...syllabi, ...rows]);
    }
    const query = {};
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    res.json(await StudyMaterial.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch study material');
  }
}

// POST /api/materials (multipart: title, subjectId, description, kind, linkUrl, section, published, file?)
export const createMaterial = [
  uploadMaterial.single('file'),
  async (req, res) => {
    try {
      const { title, subjectId, description } = req.body;
      const kind = KINDS.includes(req.body.kind) ? req.body.kind : (req.file ? 'Notes' : 'Link');
      const linkUrl = String(req.body.linkUrl || '').trim();
      if (!String(title || '').trim()) {
        discard(req.file);
        return res.status(400).json({ message: 'Title is required' });
      }
      if (!req.file && !isHttp(linkUrl)) {
        discard(req.file);
        return res.status(400).json({ message: 'Attach a file or give a valid http(s) link' });
      }
      if (linkUrl && !isHttp(linkUrl)) {
        discard(req.file);
        return res.status(400).json({ message: 'Links must start with http:// or https://' });
      }
      if (req.user.role === 'faculty') {
        if (!subjectId) {
          discard(req.file);
          return res.status(400).json({ message: 'Choose the subject this material is for' });
        }
        if (!(await teaches(req.user.identifier, subjectId))) {
          discard(req.file);
          return res.status(403).json({ message: 'You are not assigned to this subject' });
        }
      }
      const [faculty, subject] = await Promise.all([
        Faculty.findOne({ facultyId: req.user.identifier }).select('name departmentId -_id').lean(),
        subjectId ? Subject.findOne({ subjectId }).select('name semesterId -_id').lean() : null
      ]);
      if (subjectId && !subject) {
        discard(req.file);
        return res.status(404).json({ message: 'Subject not found' });
      }
      const doc = await StudyMaterial.create({
        title: String(title).trim(),
        description: String(description || '').trim(),
        kind,
        linkUrl,
        section: String(req.body.section || '').trim(),
        published: req.body.published !== 'false' && req.body.published !== false,
        subjectId: subjectId || '',
        subjectName: subject?.name || '',
        facultyId: req.user.identifier,
        facultyName: faculty?.name || req.user.name,
        semesterId: subject?.semesterId || '',
        courseId: faculty?.departmentId || req.user.departmentId || '',
        fileName: req.file?.originalname || '',
        fileUrl: req.file ? `/uploads/${req.file.filename}` : '',
        fileSize: req.file?.size || 0
      });
      res.status(201).json(doc);
    } catch (error) {
      discard(req.file);
      sendError(res, error, 'Could not upload study material');
    }
  }
];

// PUT /api/materials/:id/publish { published }
export async function publishMaterial(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Material not found' });
    const query = { _id: req.params.id };
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    const doc = await StudyMaterial.findOneAndUpdate(query, { $set: { published: Boolean(req.body.published) } }, { new: true }).lean();
    if (!doc) return res.status(404).json({ message: 'Material not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update material');
  }
}

export async function removeMaterial(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Material not found' });
    const query = { _id: req.params.id };
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    const doc = await StudyMaterial.findOneAndDelete(query);
    if (!doc) return res.status(404).json({ message: 'Material not found' });
    res.json({ message: 'Material removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove material');
  }
}
