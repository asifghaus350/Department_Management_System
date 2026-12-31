import CollegeProfile from '../models/CollegeProfile.js';
import School from '../models/School.js';
import Course from '../models/Course.js';
import ProgrammeApproval from '../models/ProgrammeApproval.js';
import Batch from '../models/Batch.js';
import AcademicSection from '../models/AcademicSection.js';
import LabGroup from '../models/LabGroup.js';
import AcademicRoom from '../models/AcademicRoom.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import Semester from '../models/Semester.js';
import AcademicSession from '../models/AcademicSession.js';
import Timetable from '../models/Timetable.js';
import Attendance from '../models/Attendance.js';
import AttendanceSession from '../models/AttendanceSession.js';
import MarkSheet from '../models/MarkSheet.js';
import Marks from '../models/Marks.js';
import ResultPublication from '../models/ResultPublication.js';
import Exam from '../models/Exam.js';
import AdmitCard from '../models/AdmitCard.js';
import Assignment from '../models/Assignment.js';
import Hod from '../models/Hod.js';
import Faculty from '../models/Faculty.js';
import { collegeOf, recordAuthority } from '../utils/authority.js';
import { collegeIdQuery, collegeOwns, academicCollegeFor } from '../middleware/collegeScope.js';
import { sendError } from '../utils/crud.js';

const TYPES = {
  schools: { model: School, code: 'schoolId', required: ['schoolId', 'name'], label: 'School' },
  departments: { model: Course, code: 'courseId', required: ['courseId', 'name'], label: 'Department / programme' },
  programmes: { model: ProgrammeApproval, code: 'code', required: ['code', 'name', 'syllabusVersion', 'effectiveTerm'], label: 'Approved programme' },
  batches: { model: Batch, code: 'batchId', required: ['batchId'], label: 'Batch' },
  sections: { model: AcademicSection, code: 'code', required: ['code'], label: 'Section' },
  labGroups: { model: LabGroup, code: 'code', required: ['code'], label: 'Lab group' },
  rooms: { model: AcademicRoom, code: 'roomNo', required: ['roomNo'], label: 'Room / lab' },
  subjects: { model: Subject, code: 'subjectId', required: ['subjectId', 'name', 'credits', 'type', 'syllabusVersion', 'effectiveTerm'], label: 'Subject version' }
};

const editable = {
  schools: ['schoolId', 'name', 'code', 'currentTerm', 'deanId', 'collegeId'],
  departments: ['courseId', 'name', 'courseType', 'schoolId', 'level', 'collegeId'],
  programmes: ['code', 'name', 'degreeType', 'schoolId', 'departmentId', 'syllabusVersion', 'effectiveTerm', 'note', 'previousVersionId'],
  batches: ['batchId', 'startYear', 'endYear', 'schoolId', 'departmentId', 'programmeApprovalId', 'sections', 'labGroups'],
  sections: ['code', 'name', 'schoolId', 'departmentId', 'batchId'],
  labGroups: ['code', 'name', 'schoolId', 'departmentId', 'batchId'],
  rooms: ['roomNo', 'name', 'type', 'building', 'floor', 'capacity', 'facilities', 'schoolId', 'departmentId'],
  subjects: ['subjectId', 'name', 'credits', 'type', 'semesterId', 'subjectCode', 'programmeApprovalId', 'batchId', 'syllabusVersion', 'effectiveTerm', 'syllabusUrl', 'electiveGroup']
};

// Whether this admin's college owns a setup record. Subjects carry no college:
// one placed in a semester belongs to that semester's college; one without a
// semester stays in the shared catalogue.
async function ownsSetupRecord(req, type, spec, doc) {
  const college = collegeOf(req);
  if (spec.model.schema.path('collegeId')) return collegeOwns(college, doc.collegeId);
  if (type === 'subjects' && doc.semesterId) {
    const owner = await academicCollegeFor('semester', doc.semesterId);
    return owner === null || collegeOwns(college, owner);
  }
  return true;
}

const accepted = (body, type) => Object.fromEntries(
  (editable[type] || []).filter((key) => body[key] !== undefined).map((key) => [key, body[key]])
);

// First check whether a record is still in use. Used records are archived,
// never deleted — historical marks/attendance/document links stay intact.
async function usageCount(type, code) {
  const checks = {
    schools: () => Promise.all([
      Course.countDocuments({ schoolId: code }), Batch.countDocuments({ schoolId: code }),
      ProgrammeApproval.countDocuments({ schoolId: code }), Student.countDocuments({ schoolId: code })
    ]),
    departments: () => Promise.all([
      Student.countDocuments({ courseId: code }), Semester.countDocuments({ courseId: code }),
      Batch.countDocuments({ departmentId: code }), ProgrammeApproval.countDocuments({ departmentId: code }),
      Hod.countDocuments({ departmentId: code }), Faculty.countDocuments({ departmentId: code })
    ]),
    programmes: () => Promise.all([
      Batch.countDocuments({ programmeApprovalId: code }), Student.countDocuments({ programmeApprovalId: code }),
      MarkSheet.countDocuments({ programmeApprovalId: code }), Attendance.countDocuments({ programmeApprovalId: code }),
      ResultPublication.countDocuments({ programmeApprovalId: code })
    ]),
    batches: () => Promise.all([
      Student.countDocuments({ batchId: code }), MarkSheet.countDocuments({ batchId: code }),
      Attendance.countDocuments({ batchId: code }), ResultPublication.countDocuments({ batchId: code }),
      AcademicSection.countDocuments({ batchId: code }), LabGroup.countDocuments({ batchId: code })
    ]),
    sections: () => Promise.all([
      Student.countDocuments({ section: code }), Timetable.countDocuments({ section: code }),
      AttendanceSession.countDocuments({ section: code }), Batch.countDocuments({ sections: code })
    ]),
    labGroups: () => Promise.all([
      Student.countDocuments({ labGroup: code }), Timetable.countDocuments({ labGroup: code }),
      Batch.countDocuments({ labGroups: code })
    ]),
    rooms: () => Promise.all([
      Timetable.countDocuments({ roomno: code }), Exam.countDocuments({ $or: [{ room: code }, { venue: code }] })
    ]),
    subjects: () => Promise.all([
      MarkSheet.countDocuments({ subjectId: code }), Attendance.countDocuments({ subjectId: code }),
      Marks.countDocuments({ subjectId: code }), Timetable.countDocuments({ subjectId: code }),
      Exam.countDocuments({ subjectId: code }), Assignment.countDocuments({ subjectId: code }),
      AdmitCard.countDocuments({ 'papers.subjectId': code })
    ])
  };
  const counts = await (checks[type] || (async () => [0]))();
  return counts.reduce((n, value) => n + (Number(value) || 0), 0);
}

function scopeFor(req, hasCollegeId = true) {
  const college = collegeOf(req);
  // Only this college's records; legacy rows without a college are MAIN's.
  const query = hasCollegeId ? { collegeId: collegeIdQuery(college) } : {};
  if (req.query.departmentId) query.departmentId = req.query.departmentId;
  if (req.query.batchId) query.batchId = req.query.batchId;
  if (req.query.schoolId) query.schoolId = req.query.schoolId;
  if (req.query.status) query.status = req.query.status;
  else if (['subjects', 'programmes', 'batches', 'sections', 'labGroups', 'rooms'].includes(req.params.type)) {
    // Archived records remain listable; include everything by default.
  }
  if (req.query.type && req.params.type === 'subjects') query.type = req.query.type;
  if (req.query.semesterId && req.params.type === 'subjects') query.semesterId = req.query.semesterId;
  if (req.params.type === 'schools' || req.params.type === 'departments' || req.params.type === 'subjects') {
    // Some legacy documents have no collegeId; scopeFor still restricts where possible.
  }
  return query;
}

export async function overview(req, res) {
  try {
    const college = collegeOf(req);
    const [schools, departments, programmes, batches, sections, labGroups, rooms, subjects, years, semesters] = await Promise.all([
      School.countDocuments({ collegeId: collegeIdQuery(college) }),
      Course.countDocuments({ collegeId: collegeIdQuery(college) }),
      ProgrammeApproval.countDocuments({ collegeId: collegeIdQuery(college) }),
      Batch.countDocuments({ collegeId: collegeIdQuery(college) }),
      AcademicSection.countDocuments({ collegeId: collegeIdQuery(college) }),
      LabGroup.countDocuments({ collegeId: collegeIdQuery(college) }),
      AcademicRoom.countDocuments({ collegeId: collegeIdQuery(college) }),
      Subject.countDocuments(),
      AcademicSession.countDocuments({ collegeId: collegeIdQuery(college) }),
      Semester.countDocuments()
    ]);
    const tree = await School.find({ collegeId: collegeIdQuery(college) }).lean();
    res.json({
      collegeId: college,
      counts: { schools, departments, programmes, batches, sections, labGroups, rooms, subjects, academicYears: years, semesters },
      schools: tree.map((school) => ({
        ...school,
        departments: [] // the client loads departments by schoolId through the setup list
      })),
      pathExample: 'School of Engineering → CSE Department → B.Tech CSE → Batch 2025-29 → Semester 3 → Section A'
    });
  } catch (error) {
    sendError(res, error, 'Could not load setup overview');
  }
}

export async function getCollege(req, res) {
  try {
    const college = collegeOf(req);
    const profile = await CollegeProfile.findOne({ collegeId: college }).lean();
    const admin = await (await import('../models/Admin.js')).default.findOne({ collegeId: college }).select('name collegeName -_id').lean();
    res.json(profile || {
      collegeId: college,
      name: admin?.collegeName || admin?.name || 'College',
      code: college,
      affiliation: '', address: '', phone: '', email: '', website: '', establishedYear: null,
      settings: { defaultTerm: '', attendanceThreshold: 75 }, isNew: true
    });
  } catch (error) {
    sendError(res, error, 'Could not load college profile');
  }
}

export async function saveCollege(req, res) {
  try {
    const college = collegeOf(req);
    const fields = ['name', 'code', 'affiliation', 'address', 'phone', 'email', 'website', 'logo', 'establishedYear', 'settings'];
    const data = Object.fromEntries(fields.filter((key) => req.body[key] !== undefined).map((key) => [key, req.body[key]]));
    if (!data.name) return res.status(400).json({ message: 'College name is required' });
    const doc = await CollegeProfile.findOneAndUpdate(
      { collegeId: college },
      { $set: { ...data, collegeId: college, updatedBy: req.user.identifier }, $setOnInsert: { createdBy: req.user.identifier } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    await recordAuthority(req, {
      action: 'update-college-profile', entityType: 'CollegeProfile', entityId: college,
      decisionBy: req.body.authority, toStatus: 'Approved', comment: req.body.note || ''
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save college profile');
  }
}

export async function listSetup(req, res) {
  try {
    const type = req.params.type;
    const spec = TYPES[type];
    if (!spec) return res.status(404).json({ message: 'Unknown setup type' });
    const rows = await spec.model.find(scopeFor(req, Boolean(spec.model.schema.path('collegeId')))).sort({ createdAt: -1 }).lean();
    const enriched = await Promise.all(rows.map(async (row) => ({
      ...row,
      usageCount: await usageCount(type, row[spec.code]),
      archived: row.status === 'Archived'
    })));
    res.json(enriched);
  } catch (error) {
    sendError(res, error, 'Could not load setup records');
  }
}

export async function createSetup(req, res) {
  try {
    const type = req.params.type;
    const spec = TYPES[type];
    if (!spec) return res.status(404).json({ message: 'Unknown setup type' });
    const missing = spec.required.filter((key) => req.body[key] === undefined || req.body[key] === '');
    if (missing.length) return res.status(400).json({ message: `Missing: ${missing.join(', ')}` });
    const data = accepted(req.body, type);
    const college = collegeOf(req);
    // A record is always created in the admin's own college, whatever the body says.
    if (spec.model.schema.path('collegeId')) data.collegeId = college;
    if (type === 'subjects' && data.semesterId) {
      const owner = await academicCollegeFor('semester', data.semesterId);
      if (owner !== null && !collegeOwns(college, owner)) return res.status(404).json({ message: 'Semester not found' });
    }
    data.createdBy = req.user.identifier;

    if (type === 'programmes' || type === 'subjects') {
      data.approvedBy = req.body.approvedBy || req.user.identifier;
      data.approvedAt = new Date();
      if (!data.effectiveTerm) return res.status(400).json({ message: 'Approved effective term is required' });
    }
    if (req.body.previousVersionId && type === 'subjects') {
      const previous = await Subject.findById(req.body.previousVersionId).lean();
      if (previous && !await ownsSetupRecord(req, 'subjects', TYPES.subjects, previous)) {
        return res.status(404).json({ message: 'Previous version not found' });
      }
      if (previous) {
        data.previousVersionId = previous.subjectId;
        await Subject.updateOne({ _id: previous._id }, {
          $set: { status: 'Archived', archivedBy: req.user.identifier, archivedAt: new Date() }
        });
      }
    }
    if (req.body.previousVersionId && type === 'programmes') {
      const previous = await ProgrammeApproval.findById(req.body.previousVersionId).lean();
      if (previous && !collegeOwns(college, previous.collegeId)) {
        return res.status(404).json({ message: 'Previous version not found' });
      }
      if (previous) {
        data.previousVersionId = previous.code;
        await ProgrammeApproval.updateOne({ _id: previous._id }, {
          $set: { status: 'Archived', archivedBy: req.user.identifier, archivedAt: new Date() }
        });
      }
    }
    if (type === 'batches') {
      data.sections = Array.isArray(data.sections) ? data.sections : [];
      data.labGroups = Array.isArray(data.labGroups) ? data.labGroups : [];
    }
    const doc = await spec.model.create(data);
    await recordAuthority(req, {
      action: `create-${type}`, entityType: spec.label, entityId: doc[spec.code],
      decisionBy: req.body.approvedBy || req.body.authority || req.user.identifier,
      toStatus: doc.status || 'Active',
      comment: type === 'programmes' || type === 'subjects'
        ? `Approved effective ${data.effectiveTerm}, syllabus ${data.syllabusVersion || '—'}`
        : req.body.note || ''
    });
    res.status(201).json({ ...doc.toObject(), usageCount: 0 });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'This code already exists' });
    sendError(res, error, 'Could not create setup record');
  }
}

export async function archiveSetup(req, res) {
  try {
    const { type, id } = req.params;
    const spec = TYPES[type];
    if (!spec) return res.status(404).json({ message: 'Unknown setup type' });
    const doc = await spec.model.findById(id);
    if (!doc || !await ownsSetupRecord(req, type, spec, doc)) return res.status(404).json({ message: 'Record not found' });
    const code = doc[spec.code];
    const used = await usageCount(type, code);
    if (doc.status === 'Archived') return res.status(409).json({ message: 'Already archived', usageCount: used });
    doc.status = 'Archived';
    doc.archivedBy = req.user.identifier;
    doc.archivedAt = new Date();
    await doc.save();
    await recordAuthority(req, {
      action: `archive-${type}`, entityType: spec.label, entityId: code,
      decisionBy: req.body.authority || req.user.identifier,
      fromStatus: 'Active', toStatus: 'Archived',
      comment: `${used} record(s) still reference this entry; history preserved`
    });
    res.json({ ...doc.toObject(), usageCount: used, archived: true });
  } catch (error) {
    sendError(res, error, 'Could not archive record');
  }
}

export async function removeSetup(req, res) {
  try {
    const { type, id } = req.params;
    const spec = TYPES[type];
    if (!spec) return res.status(404).json({ message: 'Unknown setup type' });
    const doc = await spec.model.findById(id).lean();
    if (!doc || !await ownsSetupRecord(req, type, spec, doc)) return res.status(404).json({ message: 'Record not found' });
    const used = await usageCount(type, doc[spec.code]);
    if (used > 0) {
      return res.status(409).json({
        message: `Cannot delete: ${used} record(s) still use this entry. Archive it instead to preserve history.`,
        usageCount: used
      });
    }
    await spec.model.deleteOne({ _id: id });
    await recordAuthority(req, {
      action: `delete-${type}`, entityType: spec.label, entityId: doc[spec.code],
      decisionBy: req.body.authority || req.user.identifier, toStatus: 'Deleted'
    });
    res.json({ message: 'Setup record deleted (it was unused)' });
  } catch (error) {
    sendError(res, error, 'Could not delete record');
  }
}

/**
 * GET /api/admin/setup/snapshot?batchId=2025-29
 * The immutable link between a batch, its approved programme/syllabus version,
 * and the marksheet/attendance records that were created under it.
 */
export async function snapshot(req, res) {
  try {
    const batchId = String(req.query.batchId || '').trim();
    const batch = await Batch.findOne({ batchId }).lean();
    if (!batch) return res.status(404).json({ message: 'Batch not found' });
    const approval = batch.programmeApprovalId
      ? await ProgrammeApproval.findOne({ _id: batch.programmeApprovalId }).lean()
      : null;
    const subjects = await Subject.find({
      $or: [{ batchId }, ...(approval ? [{ programmeApprovalId: String(approval._id) }] : [])]
    }).select('subjectId name credits type syllabusVersion effectiveTerm status').lean();
    const [markSheets, attendance, results] = await Promise.all([
      MarkSheet.find({ batchId }).select('subjectId semesterId status syllabusVersion batchId').lean(),
      Attendance.find({ batchId }).select('subjectId attendanceDate status syllabusVersion batchId').limit(100).lean(),
      ResultPublication.find({ batchId }).select('semesterId version scope publishedAt syllabusVersion').lean()
    ]);
    res.json({
      batch,
      approval,
      effectiveTerm: approval?.effectiveTerm || '',
      syllabusVersion: approval?.syllabusVersion || '',
      subjects,
      records: { markSheets: markSheets.length, attendance: attendance.length, results: results.length },
      markSheets,
      attendance,
      results
    });
  } catch (error) {
    sendError(res, error, 'Could not load setup snapshot');
  }
}
