// Safe review of legacy study material whose stored audience is empty.
// Dry run by default; --apply only narrows ambiguous records and never deletes
// material or files. Preserves the original values in `legacyAudience`.
//   node scripts/review-material-audience.js            # report only
//   node scripts/review-material-audience.js --apply    # safe restrictions
import 'dotenv/config';
import mongoose from 'mongoose';
import StudyMaterial from '../src/models/StudyMaterial.js';
import TeachingAllocation from '../src/models/TeachingAllocation.js';
import Student from '../src/models/Student.js';
import { scopeFor } from '../src/services/assignmentScope.js';

const apply = process.argv.includes('--apply');
await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');
const rows = await StudyMaterial.find({ published: { $ne: false } }).lean();
const report = [];
try {
  for (const material of rows) {
    const stored = material.audience || {};
    const hasAudience = (stored.sections?.length || 0) || (stored.labGroups?.length || 0) || (stored.rollnos?.length || 0);
    if (material.subjectId && hasAudience) continue; // already explicit
    if (!material.subjectId) continue; // legitimate general material — reviewed separately
    const scope = await scopeFor({
      facultyId: material.facultyId, subjectId: material.subjectId, semesterId: material.semesterId
    });
    const sections = scope.sections || [];
    const labGroups = scope.labGroups || [];
    const query = { semesterId: material.semesterId, enrolmentStatus: { $in: ['Active', 'Provisional'] } };
    if (sections.length) query.section = { $in: sections };
    if (labGroups.length) query.labGroup = { $in: labGroups };
    if (scope.courseIds?.length) query.courseId = { $in: scope.courseIds };
    const eligible = await Student.countDocuments(query);
    const currentlyVisible = await Student.countDocuments({
      semesterId: material.semesterId, courseId: material.courseId || { $exists: true }
    });
    const ambiguous = Boolean(scope.error) || (!sections.length && !labGroups.length);
    report.push({
      materialId: String(material._id),
      title: material.title,
      facultyId: material.facultyId,
      subjectId: material.subjectId,
      semester: material.semesterId,
      authorizedSections: sections.join(', ') || '(none)',
      authorizedLabGroups: labGroups.join(', ') || '(none)',
      storedAudience: hasAudience ? 'explicit' : 'empty/legacy',
      actualVisibleSections: currentlyVisible,
      potentialRecipients: eligible,
      publicationStatus: material.published === false ? 'Draft' : 'Published',
      attachment: material.fileUrl ? 'file' : (material.linkUrl ? 'link' : 'none'),
      flag: ambiguous ? 'AMBIGUOUS — needs authorized review' : 'SAFE TO NARROW',
      reason: scope.error?.message || ''
    });

    if (apply && !ambiguous) {
      await StudyMaterial.updateOne(
        { _id: material._id },
        {
          $set: {
            legacyAudience: stored,
            audience: {
              scopeType: 'allocation', sections, labGroups, rollnos: [],
              courseIds: scope.courseIds || [], batches: [], semesterIds: [material.semesterId],
              source: scope.source || 'TeachingAllocation', resolvedAt: new Date()
            }
          }
        }
      );
    }
  }
  console.table(report);
  console.log(`${report.length} legacy record(s) reviewed. ${apply ? 'Safe narrowing applied.' : 'Dry run — nothing changed.'}`);
  console.log('No material or uploaded file was deleted. Ambiguous records remain unchanged and should be reviewed by an authorized officer.');
} finally {
  await mongoose.disconnect();
}
