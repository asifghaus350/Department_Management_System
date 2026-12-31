import Announcement from '../models/Announcement.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import { crudHandlers, sendError } from '../utils/crud.js';
import { uploadDocuments } from '../config/upload.js';
import { collegeIdQuery, collegeQuery } from '../middleware/collegeScope.js';
import { collegeOf } from '../utils/authority.js';

export const { update: updateAnnouncement, remove: removeAnnouncement } =
  crudHandlers(Announcement, 'content');

// The notices a user is allowed to read: published + not expired + targeted to
// their school / department / programme / batch / section / subject.
export async function audienceFilter(user) {
  let dept = user.departmentId || '';
  let school = user.schoolId || '';
  let programme = '';
  let batch = '';
  let section = '';
  let subjectIds = [];
  if (user.role === 'student') {
    const student = await Student.findOne({ rollno: user.identifier })
      .select('courseId schoolId semesterId section -_id')
      .lean();
    dept = student?.courseId || '';
    school = student?.schoolId || '';
    programme = student?.courseId || '';
    batch = student?.semesterId || '';
    section = student?.section || '';
    // Subjects this student is enrolled in: the semester's non-elective
    // subjects plus their approved electives. An elective's notice reaches
    // only the students who took it (MA4).
    const Subject = (await import('../models/Subject.js')).default;
    const ElectiveRegistration = (await import('../models/ElectiveRegistration.js')).default;
    const [core, approved] = await Promise.all([
      Subject.find({ semesterId: batch, type: { $ne: 'Elective' } }).select('subjectId -_id').lean(),
      ElectiveRegistration.find({ rollno: user.identifier, status: 'Approved' }).select('subjectId -_id').lean()
    ]);
    subjectIds = [...new Set([...core.map((s) => s.subjectId), ...approved.map((a) => a.subjectId)])];
  } else if (user.role === 'faculty' && !dept) {
    const faculty = await Faculty.findOne({ facultyId: user.identifier })
      .select('departmentId schoolId -_id')
      .lean();
    dept = faculty?.departmentId || '';
    school = faculty?.schoolId || '';
  }

  const clauses = [{ audienceScope: 'all' }];
  // Staff-only notices are visible to every non-staff-role login.
  if (user.role !== 'student') clauses.push({ audienceScope: 'staff' });
  if (school) clauses.push({ audienceScope: 'school', schoolId: school });
  if (dept) clauses.push({ audienceScope: 'department', departmentId: dept });
  if (programme) clauses.push({ audienceScope: 'programme', $or: [{ programmeId: programme }, { courseId: programme }] });
  // A narrowing field left blank on the notice means "all" (the admin form
  // offers "All" for school, department and semester). A filled field must
  // match the reader, so a CSE section B notice never reaches ECE section B.
  const matchOrBlank = (field, value) => ({ [field]: { $in: [value, '', null] } });
  const programmeOrBlank = {
    $or: [
      { programmeId: programme },
      { courseId: programme },
      { programmeId: { $in: ['', null] }, courseId: { $in: ['', null] } }
    ]
  };
  if (batch) clauses.push({ audienceScope: 'batch', ...matchOrBlank('departmentId', dept), batch });
  if (section) {
    const narrowing = [
      ...(school ? [matchOrBlank('schoolId', school)] : []),
      ...(dept ? [matchOrBlank('departmentId', dept)] : []),
      ...(batch ? [matchOrBlank('batch', batch)] : []),
      ...(programme ? [programmeOrBlank] : [])
    ];
    clauses.push({ audienceScope: 'section', section, ...(narrowing.length ? { $and: narrowing } : {}) });
  }
  if (subjectIds.length) clauses.push({ audienceScope: 'subject', ...matchOrBlank('departmentId', dept), subjectId: { $in: subjectIds } });
  if (['admin', 'dean'].includes(user.role)) {
    clauses.push({ audienceScope: { $in: ['school', 'department', 'programme', 'batch', 'section', 'subject'] } });
  }

  return {
    $and: [
      // A notice belongs to one college; nobody reads another college's notices.
      { collegeId: collegeIdQuery(user.collegeId) },
      { published: { $ne: false } },
      { $or: [{ publishDate: { $exists: false } }, { publishDate: null }, { publishDate: { $lte: new Date() } }] },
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
    res.json(await Announcement.find(await audienceFilter(req.user)).sort({ publishDate: -1, date: -1, createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch announcements');
  }
}

// Full list for authorized staff (unfiltered by audience).
export async function listAllAnnouncements(req, res) {
  try {
    res.json(await Announcement.find({ collegeId: collegeQuery(req) }).sort({ publishDate: -1, date: -1, createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch announcements');
  }
}

export async function createAnnouncement(req, res) {
  try {
    const { title, content, audienceScope = 'all' } = req.body;
    if (!content) return res.status(400).json({ message: 'Content is required' });
    const doc = await Announcement.create({
      collegeId: collegeOf(req),
      title,
      content,
      audienceScope,
      schoolId: req.body.schoolId || '',
      courseId: req.body.courseId || '',
      programmeId: req.body.programmeId || req.body.courseId || '',
      departmentId: req.body.departmentId || '',
      batch: req.body.batch || '',
      section: req.body.section || '',
      subjectId: req.body.subjectId || '',
      sender: req.body.sender || req.user?.identifier || '',
      publishDate: req.body.publishDate ? new Date(req.body.publishDate) : new Date(),
      published: req.body.published !== false,
      date: req.body.date ? new Date(req.body.date) : new Date(),
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : null,
      attachments: Array.isArray(req.body.attachments) ? req.body.attachments : []
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create announcement');
  }
}

// POST /api/announcements/:id/attachments — upload notice attachments
export async function uploadNoticeAttachment(req, res) {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file uploaded' });
    if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(404).json({ message: 'Notice not found' });
    const doc = await Announcement.findOne({ _id: req.params.id, collegeId: collegeQuery(req) });
    if (!doc) return res.status(404).json({ message: 'Notice not found' });
    doc.attachments.push({
      name: req.file.originalname,
      file: `/uploads/${req.file.filename}`,
      size: req.file.size
    });
    await doc.save();
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not upload attachment');
  }
}
