import FacultySubject from '../models/FacultySubject.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import { sendError } from '../utils/crud.js';
import { emitSync } from '../realtime/index.js';
import { collegeIdQuery } from '../middleware/collegeScope.js';

export async function listAllotments(req, res) {
  try {
    const college = collegeIdQuery(req.collegeId);
    const ownedFaculty = await Faculty.find({ collegeId: college }).select('facultyId name -_id').lean();
    const ownedIds = new Set(ownedFaculty.map((f) => f.facultyId));
    const rows = (await FacultySubject.find(req.scopeFilter || {}).sort({ createdAt: -1 }).lean())
      .filter((row) => ownedIds.has(row.facultyId));
    const faculty = ownedFaculty;
    const subjects = await Subject.find().select('subjectId name semesterId -_id').lean();
    const fMap = Object.fromEntries(faculty.map((f) => [f.facultyId, f.name]));
    const sMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    res.json(
      rows.map((row) => ({
        ...row,
        facultyName: fMap[row.facultyId] || row.facultyId,
        subjectName: sMap[row.subjectId]?.name || row.subjectId,
        semesterName: sMap[row.subjectId]?.semesterId || row.semesterId
      }))
    );
  } catch (error) {
    sendError(res, error, 'Could not fetch allotments');
  }
}

export async function createAllotment(req, res) {
  try {
    const { facultyId, subjectId, semesterId, courseId } = req.body;
    if (!facultyId || !subjectId) {
      return res.status(400).json({ message: 'facultyId and subjectId are required' });
    }
    const faculty = await Faculty.findOne({ facultyId, collegeId: collegeIdQuery(req.collegeId) })
      .select('facultyId accountStatus -_id').lean();
    if (!faculty) return res.status(404).json({ message: 'Faculty not found in your college' });
    if (faculty.accountStatus !== 'Active') return res.status(403).json({ message: 'Faculty account is inactive' });
    if (semesterId || courseId) {
      const subject = await Subject.findOne({ subjectId }).select('semesterId -_id').lean();
      if (!subject) return res.status(404).json({ message: 'Subject not found' });
      if (semesterId && subject.semesterId && subject.semesterId !== semesterId) {
        return res.status(409).json({ message: 'Subject does not belong to the selected semester' });
      }
    }
    const doc = await FacultySubject.create({ facultyId, subjectId, semesterId, courseId });
    emitSync('allocation.updated', { users: [facultyId], roles: ['hod', 'admin'] },
      { resourceId: doc._id, version: 1 });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not allot subject');
  }
}

export async function removeAllotment(req, res) {
  try {
    const existing = await FacultySubject.findById(req.params.id).lean();
    if (!existing) return res.status(404).json({ message: 'Allotment not found' });
    const faculty = await Faculty.findOne({ facultyId: existing.facultyId, collegeId: collegeIdQuery(req.collegeId) })
      .select('_id').lean();
    if (!faculty) return res.status(404).json({ message: 'Allotment not found' });
    const doc = await FacultySubject.findByIdAndDelete(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Allotment not found' });
    emitSync('allocation.revoked', { users: [doc.facultyId], roles: ['hod', 'admin'] },
      { resourceId: doc._id, version: Date.now() });
    res.json({ message: 'Allotment removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove allotment');
  }
}
