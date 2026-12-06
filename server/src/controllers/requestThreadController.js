import RequestThread from '../models/RequestThread.js';
import Notification from '../models/Notification.js';
import { sendError } from '../utils/crud.js';

// Get or create the thread for a request, and return it with messages.
async function threadFor(kind, reference, rollno) {
  let thread = await RequestThread.findOne({ kind, reference });
  if (!thread) {
    thread = await RequestThread.create({ kind, reference, rollno, messages: [] });
  }
  return thread;
}

// GET /api/requests/:kind/:reference/thread — messages for one request (owner or reviewer).
export async function getThread(req, res) {
  try {
    const { kind, reference } = req.params;
    const thread = await RequestThread.findOne({ kind, reference }).lean();
    if (!thread) return res.json({ kind, reference, messages: [] });
    // Ownership: a student may only read their own request thread.
    if (req.user.role === 'student' && thread.rollno !== req.user.identifier) {
      return res.status(403).json({ message: 'This request belongs to another student' });
    }
    res.json(thread);
  } catch (error) {
    sendError(res, error, 'Could not load request thread');
  }
}

// POST /api/requests/:kind/:reference/reply — student replies to a clarification
// on their own request, or a reviewer replies to the student.
export async function replyToThread(req, res) {
  try {
    const { kind, reference } = req.params;
    const message = String(req.body.message || '').trim();
    if (!message) return res.status(400).json({ message: 'Reply message is required' });

    let thread = await RequestThread.findOne({ kind, reference });
    if (thread && req.user.role === 'student' && thread.rollno !== req.user.identifier) {
      return res.status(403).json({ message: 'This request belongs to another student' });
    }
    if (!thread) {
      // Allow the first message to create the thread when the student knows their reference.
      const rollno = req.user.role === 'student' ? req.user.identifier : String(req.body.rollno || '');
      if (!rollno) return res.status(404).json({ message: 'Request thread not found' });
      thread = await RequestThread.create({ kind, reference, rollno, messages: [] });
    }

    thread.messages.push({
      author: req.user.identifier,
      role: req.user.role,
      message,
      at: new Date()
    });
    await thread.save();

    // Notify the other side that there is a new reply.
    const recipient = req.user.role === 'student'
      ? (thread.messages.find((m) => m.role !== 'student')?.author || '')
      : thread.rollno;
    if (recipient) {
      await Notification.create({
        title: 'New reply on your request',
        message: `There is a new reply on request ${reference}.`,
        audience: req.user.role === 'student' ? 'student' : req.user.role,
        recipient,
        category: 'request',
        link: `/student/requests?ref=${encodeURIComponent(reference)}`,
        recordId: reference,
        createdBy: req.user.identifier
      });
    }

    res.status(201).json(thread);
  } catch (error) {
    sendError(res, error, 'Could not save reply');
  }
}
