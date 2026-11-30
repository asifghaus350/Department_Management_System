import StudyMaterial from '../models/StudyMaterial.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import { sendError } from '../utils/crud.js';
import { uploadMaterial } from '../config/upload.js';

export async function listMaterials(req, res) {
  try {
    const query = {};
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'student') {
      const student = await Student.findOne({ rollno: req.user.identifier })
        .select('semesterId courseId -_id')
        .lean();
      query.$or = [
        { semesterId: student?.semesterId || '' },
        { courseId: student?.courseId || '' }
      ];
    } else if (req.user.role === 'hod') {
      query.courseId = req.user.departmentId;
    }
    res.json(await StudyMaterial.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch study material');
  }
}

export const createMaterial = [
  uploadMaterial.single('file'),
  async (req, res) => {
    try {
      const { title, subjectId, description } = req.body;
      if (!title || !req.file) {
        return res.status(400).json({ message: 'Title and a file are required' });
      }
      const faculty = await Faculty.findOne({ facultyId: req.user.identifier })
        .select('name departmentId -_id')
        .lean();
      const subject = subjectId
        ? await Subject.findOne({ subjectId }).select('name semesterId -_id').lean()
        : null;
      const doc = await StudyMaterial.create({
        title: String(title).trim(),
        description: String(description || '').trim(),
        subjectId: subjectId || '',
        subjectName: subject?.name || '',
        facultyId: req.user.identifier,
        facultyName: faculty?.name || req.user.name,
        semesterId: subject?.semesterId || '',
        courseId: faculty?.departmentId || '',
        fileName: req.file.originalname,
        fileUrl: `/uploads/${req.file.filename}`,
        fileSize: req.file.size
      });
      res.status(201).json(doc);
    } catch (error) {
      sendError(res, error, 'Could not upload study material');
    }
  }
];

export async function removeMaterial(req, res) {
  try {
    const query = { _id: req.params.id };
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    const doc = await StudyMaterial.findOneAndDelete(query);
    if (!doc) return res.status(404).json({ message: 'Material not found' });
    res.json({ message: 'Material removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove material');
  }
}
