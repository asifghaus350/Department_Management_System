import Dean from '../models/Dean.js';
import Hod from '../models/Hod.js';
import AcademicEscalation from '../models/AcademicEscalation.js';
import { notifyAuthorityOnce } from './authorityLifecycle.js';

export { notifyAuthorityOnce };

/** Notify eligible reviewing authorities and record routing for an escalation. */
export async function findAlternativeReviewerIfNeeded({ req, escalation }) {
  const collegeId = escalation.collegeId;
  const deans = await Dean.find({ schoolId: escalation.schoolId, collegeId })
    .select('deanId name -_id').lean();
  const candidates = deans.filter((d) => d.deanId !== req.user.identifier);
  let reviewer = candidates[0]
    || (await Hod.find({ departmentId: escalation.departmentId, collegeId })
      .select('hodId name -_id').lean())
      .find((h) => h.hodId !== req.user.identifier);
  if (!reviewer) return null;
  const identifier = reviewer.deanId || reviewer.hodId;
  await AcademicEscalation.updateOne({ _id: escalation._id }, {
    $set: { reviewingAuthority: identifier }
  });
  await notifyAuthorityOnce({
    recipient: identifier,
    audience: reviewer.deanId ? 'dean' : 'hod',
    title: `Academic escalation raised: ${escalation.reference}`,
    message: `${req.user.identifier} escalated ${escalation.originalType} ${escalation.originalId || ''}: ${escalation.reason}`,
    category: 'request',
    link: reviewer.deanId ? '/dean/timetable-oversight' : '/hod/timetable',
    recordId: String(escalation._id),
    createdBy: req.user.identifier,
    collegeId,
    departmentId: escalation.departmentId
  });
  return reviewer;
}
