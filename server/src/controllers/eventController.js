import Event from '../models/Event.js';
import mongoose from 'mongoose';
import { sendError } from '../utils/crud.js';
import { collegeQuery } from '../middleware/collegeScope.js';
import { collegeOf } from '../utils/authority.js';

// Events belong to one college: read, edit and delete stay inside it.

// Events this user may see: their college, their role (or "all"), and either
// no department or their own. Shared by the Events page and the dashboard
// card, so both show the same events (MA5).
export function eventAudienceQuery(req) {
  // Same rule as notifications: the department narrows an event, it never
  // widens it to roles outside the event's audience.
  return {
    collegeId: collegeQuery(req),
    $and: [
      { $or: [{ audience: 'all' }, { audience: req.user.role }] },
      { $or: [{ departmentId: { $in: ['', null] } }, { departmentId: { $exists: false } }, ...(req.user.departmentId ? [{ departmentId: req.user.departmentId }] : [])] }
    ]
  };
}

export async function listEvents(req, res) {
  try {
    res.json(await Event.find(eventAudienceQuery(req)).sort({ date: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch events');
  }
}

export async function createEvent(req, res) {
  try {
    const { title, date, description, time, location, audience = 'all', departmentId = '' } = req.body;
    if (!title || !date) return res.status(400).json({ message: 'title and date are required' });
    const doc = await Event.create({
      collegeId: collegeOf(req),
      title, date: new Date(date), description, time, location,
      audience, departmentId, createdBy: req.user.identifier
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create event');
  }
}

export async function updateEvent(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Event not found' });
    const data = { ...req.body };
    delete data.collegeId;
    if (data.date) data.date = new Date(data.date);
    const doc = await Event.findOneAndUpdate({ _id: req.params.id, collegeId: collegeQuery(req) }, data, { new: true, runValidators: true }).lean();
    if (!doc) return res.status(404).json({ message: 'Event not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update event');
  }
}

export async function removeEvent(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Event not found' });
    const doc = await Event.findOneAndDelete({ _id: req.params.id, collegeId: collegeQuery(req) });
    if (!doc) return res.status(404).json({ message: 'Event not found' });
    res.json({ message: 'Event deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete event');
  }
}
