import Announcement from '../models/Announcement.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import { crudHandlers, sendError } from '../utils/crud.js';

export const { update: updateAnnouncement, remove: removeAnnouncement } =
  crudHandlers(Announcement, 'content');

// The notices a user is allowed to read (audience match + not expired).
export async function audienceFilter(user) {
  let dept = user.departmentId || '';
  let batch = '';
  let section = '';
  if (user.role === 'student') {
    const student = await Student.findOne({ rollno: user.identifier })
      .select('courseId semesterId section -_id')
      .lean();
    dept = student?.courseId || '';
    batch = student?.semesterId || '';
    section = student?.section || '';
  } else if (user.role === 'faculty' && !dept) {
    const faculty = await Faculty.findOne({ facultyId: user.identifier })
      .select('departmentId -_id')
      .lean();
    dept = faculty?.departmentId || '';
  }

  const clauses = [{ audienceScope: 'all' }];
  if (dept) clauses.push({ audienceScope: 'department', departmentId: dept });
  if (batch) clauses.push({ audienceScope: 'batch', batch });
  if (section) clauses.push({ audienceScope: 'section', section });
  if (['admin', 'dean'].includes(user.role)) {
    clauses.push({ audienceScope: { $in: ['department', 'batch', 'section'] } });
  }
  return {
    $and: [
      { $or: clauses },
      { $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gte: new Date() } }] }
    ]
  };
}

export async function getAnnouncement(req, res) {
  try {
    if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(404).json({ message: 'Record not found' });
    const doc = await Announcement.findOne({ _id: req.params.id, ...(await audienceFilter(req.user)) }).lean();
    if (!doc) return res.status(404).json({ message: 'Record not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not fetch announcement');
  }
}

export async function listAnnouncements(req, res) {
  try {
    res.json(await Announcement.find(await audienceFilter(req.user)).sort({ date: -1, createdAt: -1 }).lean());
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
