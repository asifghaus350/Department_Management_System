import Notification from '../models/Notification.js';
import { sendError } from '../utils/crud.js';
import { collegeIdQuery, resolveCollegeId } from '../middleware/collegeScope.js';

const callerCollege = (req) => resolveCollegeId(req.collegeId ?? req.user?.collegeId);

const visible = (rows, user) =>
  rows.map((row) => ({
    ...row,
    read: row.reads.some((r) => r.user === user.identifier && r.role === user.role)
  }));

export async function listNotifications(req, res) {
  try {
    // A department-targeted notification still has an audience: an HOD
    // notice for the department's faculty must not reach its students.
    // Untargeted rows (no department) reach the audience everywhere.
    const query = {
      $and: [
        { $or: [{ audience: 'all' }, { audience: req.user.role }] },
        { $or: [{ departmentId: { $in: ['', null] } }, { departmentId: { $exists: false } }, ...(req.user.departmentId ? [{ departmentId: req.user.departmentId }] : [])] }
      ]
    };
    const personal = {
      $or: [{ recipient: '' }, { recipient: { $exists: false } }, { recipient: req.user.identifier }]
    };
    const college = { collegeId: collegeIdQuery(callerCollege(req)) };
    const rows = await Notification.find({ $and: [query, personal, college] }).sort({ createdAt: -1 }).limit(50).lean();
    res.json(visible(rows, req.user));
  } catch (error) {
    sendError(res, error, 'Could not fetch notifications');
  }
}

export async function createNotification(req, res) {
  try {
    const { title, message, audience = 'all', departmentId = '' } = req.body;
    if (!title || !message) {
      return res.status(400).json({ message: 'title and message are required' });
    }
    const doc = await Notification.create({
      title,
      message,
      audience,
      departmentId,
      collegeId: callerCollege(req),
      createdBy: req.user.identifier
    });
    res.status(201).json({ ...doc.toObject(), read: false });
  } catch (error) {
    sendError(res, error, 'Could not create notification');
  }
}

export async function markRead(req, res) {
  try {
    if (!/^[a-f0-9]{24}$/i.test(String(req.params.id))) {
      return res.status(404).json({ message: 'Notification not found' });
    }
    const visibleToUser = {
      $and: [
        { $or: [{ audience: 'all' }, { audience: req.user.role }] },
        { $or: [{ departmentId: { $in: ['', null] } }, { departmentId: { $exists: false } }, ...(req.user.departmentId ? [{ departmentId: req.user.departmentId }] : [])] },
        { $or: [{ recipient: '' }, { recipient: { $exists: false } }, { recipient: req.user.identifier }] },
        { collegeId: collegeIdQuery(callerCollege(req)) }
      ]
    };
    const doc = await Notification.findOne({ _id: req.params.id, ...visibleToUser });
    if (!doc) return res.status(404).json({ message: 'Notification not found' });
    const exists = doc.reads.some((r) => r.user === req.user.identifier && r.role === req.user.role);
    if (!exists) {
      doc.reads.push({ user: req.user.identifier, role: req.user.role });
      await doc.save();
    }
    res.json({ message: 'Marked as read' });
  } catch (error) {
    sendError(res, error, 'Could not mark notification');
  }
}

export async function removeNotification(req, res) {
  try {
    if (!/^[a-f0-9]{24}$/i.test(String(req.params.id))) {
      return res.status(404).json({ message: 'Notification not found' });
    }
    const doc = await Notification.findOneAndDelete({
      _id: req.params.id,
      collegeId: collegeIdQuery(callerCollege(req))
    });
    if (!doc) return res.status(404).json({ message: 'Notification not found' });
    res.json({ message: 'Notification deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete notification');
  }
}
