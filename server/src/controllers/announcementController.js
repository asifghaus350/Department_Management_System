import Announcement from '../models/Announcement.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import { crudHandlers, sendError } from '../utils/crud.js';

export const { get: getAnnouncement, update: updateAnnouncement, remove: removeAnnouncement } =
  crudHandlers(Announcement, 'content');

export async function listAnnouncements(req, res) {
  try {
    let dept = req.user.departmentId || '';
    let batch = '';
    let section = '';
    if (req.user.role === 'student') {
      const student = await Student.findOne({ rollno: req.user.identifier })
        .select('courseId semesterId section -_id')
        .lean();
      dept = student?.courseId || '';
      batch = student?.semesterId || '';
      section = student?.section || '';
    } else if (req.user.role === 'faculty' && !dept) {
      const faculty = await Faculty.findOne({ facultyId: req.user.identifier })
        .select('departmentId -_id')
        .lean();
      dept = faculty?.departmentId || '';
    }

    const clauses = [{ audienceScope: 'all' }];
    if (dept) clauses.push({ audienceScope: 'department', departmentId: dept });
    if (batch) clauses.push({ audienceScope: 'batch', batch });
    if (section) clauses.push({ audienceScope: 'section', section });
    // Leadership sees every notice in their own department plus global notices.
    if (['admin', 'dean'].includes(req.user.role)) {
      clauses.push({ audienceScope: { $in: ['department', 'batch', 'section'] } });
    }

    const now = new Date();
    res.json(await Announcement.find({
      $and: [
        { $or: clauses },
        { $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: now } }] }
      ]
    }).sort({ date: -1, createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch announcements');
  }
}

export async function createAnnouncement(req, res) {
  try {
    const { title, content, courseId, date } = req.body;
    if (!content) return res.status(400).json({ message: 'Content is required' });
    const doc = await Announcement.create({
      title,
      content,
      courseId,
      date: date ? new Date(date) : new Date()
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create announcement');
  }
}
