import Notification from '../models/Notification.js';

// Send a notification to a specific recipient. The optional link opens the
// exact record (timetable change, fee receipt, admit card, result, request).
export async function notifyRecipient({
  recipient, audience = 'student', title, message, category = 'general',
  link = '', recordId = '', createdBy = 'system', collegeId = 'MAIN', departmentId = ''
}) {
  if (!recipient && audience === 'student') return null;
  return Notification.create({
    title,
    message,
    audience,
    recipient: recipient || '',
    departmentId: departmentId || '',
    collegeId: collegeId || 'MAIN',
    category,
    link,
    recordId,
    createdBy
  });
}

// X7: tells the requester that their request was decided. A notification that
// cannot be stored is logged and never undoes the decision already saved.
const ROLE_AUDIENCE = ['admin', 'dean', 'hod', 'faculty', 'student', 'examCell'];
export async function notifyDecision({
  recipient, role = 'student', title, message, reference = '', link, recordId = '', createdBy = 'system', collegeId = 'MAIN'
}) {
  if (!recipient) return null;
  const audience = ROLE_AUDIENCE.includes(role) ? role : 'student';
  try {
    return await notifyRecipient({
      recipient, audience, title, message, category: 'request',
      link: link ?? (audience === 'student' && reference ? `/student/requests?ref=${encodeURIComponent(reference)}` : ''),
      recordId: String(recordId || reference || ''), createdBy, collegeId: collegeId || 'MAIN'
    });
  } catch (error) {
    console.error(`Decision notification for ${recipient} failed:`, error.message);
    return null;
  }
}

// X12: one notification to each student in a list. The same title and text
// for the same record is never sent twice to a student, so a repeated save
// does not spam. A failure is logged and never undoes the change it reports.
export async function notifyStudents(rollnos, { title, message, category = 'general', link = '', recordId = '', createdBy = 'system', collegeId = 'MAIN' }) {
  const wanted = [...new Set((rollnos || []).filter(Boolean))];
  if (!wanted.length) return 0;
  try {
    const seen = new Set(await Notification.distinct('recipient', {
      recipient: { $in: wanted }, recordId: String(recordId || ''), title, message
    }));
    const docs = wanted.filter((rollno) => !seen.has(rollno)).map((recipient) => ({
      title, message, audience: 'student', recipient, category, link,
      recordId: String(recordId || ''), createdBy, collegeId: collegeId || 'MAIN'
    }));
    if (docs.length) await Notification.insertMany(docs);
    return docs.length;
  } catch (error) {
    console.error(`Notification "${title}" failed:`, error.message);
    return 0;
  }
}

// Deep-link builders — one place so every notification points at a real screen.
export const links = {
  classReschedule: (changeId) => `/student/timetable?change=${encodeURIComponent(changeId)}`,
  feeVerification: (paymentId) => `/student/fees?receipt=${encodeURIComponent(paymentId)}`,
  admitCard: (sessionId) => `/student/exams?sessionId=${encodeURIComponent(sessionId)}&tab=admit`,
  result: (semesterId) => `/student/results?semesterId=${encodeURIComponent(semesterId)}`,
  request: (reference) => `/student/requests?ref=${encodeURIComponent(reference)}`
};
