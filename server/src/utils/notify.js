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

// Deep-link builders — one place so every notification points at a real screen.
export const links = {
  classReschedule: (changeId) => `/student/timetable?change=${encodeURIComponent(changeId)}`,
  feeVerification: (paymentId) => `/student/fees?receipt=${encodeURIComponent(paymentId)}`,
  admitCard: (sessionId) => `/student/exams?sessionId=${encodeURIComponent(sessionId)}&tab=admit`,
  result: (semesterId) => `/student/results?semesterId=${encodeURIComponent(semesterId)}`,
  request: (reference) => `/student/requests?ref=${encodeURIComponent(reference)}`
};
