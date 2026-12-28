import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import StudyMaterial from '../models/StudyMaterial.js';
import Faculty from '../models/Faculty.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import TeachingAllocation from '../models/TeachingAllocation.js';
import Notification from '../models/Notification.js';
import { sendError } from '../utils/crud.js';
import { emitSync } from '../realtime/index.js';
import { uploadMaterial, uploadDir } from '../config/upload.js';
import { enrolledSubjects } from '../utils/enrolment.js';
import { resolveRecipients, scopeFor, ALL_ASSIGNED } from '../services/assignmentScope.js';
import { recordAuthority, collegeOf } from '../utils/authority.js';
import { collegeIdQuery, collegeOwns } from '../middleware/collegeScope.js';

const KINDS = ['Notes', 'Syllabus', 'Link', 'Reference', 'File'];
const isHttp = (value) => /^https?:\/\/\S+$/i.test(String(value || '').trim());
const discard = (file) => file && fs.unlink(path.join(uploadDir, file.filename), () => {});
const text = (value) => String(value ?? '').trim();

/** Broad DB filter; exact audience is enforced by isMaterialVisible(). */
export async function studentMaterialQuery(rollno) {
  const student = await Student.findOne({ rollno }).select('rollno semesterId courseId schoolId collegeId section -_id').lean();
  if (!student) return { _id: null };
  const subjects = await enrolledSubjects(student);
  return {
    published: { $ne: false },
    archived: { $ne: true },
    $or: [
      { subjectId: { $in: subjects.map((s) => s.subjectId) } },
      {
        subjectId: { $in: ['', null] },
        $or: [
          { courseId: student.courseId || '__none__' },
          { schoolId: student.schoolId || '__none__' },
          { collegeId: student.collegeId || '__none__' },
          // "Institution" means the publisher's own college, never every college.
          { 'audience.scopeType': 'institution', collegeId: collegeIdQuery(student.collegeId) }
        ]
      }
    ]
  };
}

/**
 * Single source of truth for student visibility. Handles explicit audiences,
 * lab groups, individually selected students, electives and legacy records.
 */
export async function isMaterialVisible(material, student) {
  if (!material || material.published === false || material.archived) return false;
  const audience = material.audience || {};
  if (audience.rollnos?.length) return audience.rollnos.includes(student.rollno);
  if (material.subjectId) {
    const subjects = await enrolledSubjects(student);
    if (!subjects.some((s) => s.subjectId === material.subjectId)) return false;
    if (student.enrolmentStatus && !['Active', 'Provisional'].includes(student.enrolmentStatus)) return false;
    if (audience.labGroups?.length && !audience.labGroups.includes(student.labGroup || '')) return false;
    if (audience.sections?.length && !audience.sections.includes(student.section || '')) return false;
    if (!audience.sections?.length && !audience.labGroups?.length) {
      // Legacy record with no stored audience: only the owner's currently
      // approved allocation may narrow it; never expand to every section.
      const scope = await scopeFor({
        facultyId: material.facultyId, subjectId: material.subjectId, semesterId: material.semesterId
      });
      if (scope.error) return false;
      if (scope.sections.length && !scope.sections.includes(student.section || '')) return false;
      if (scope.labGroups.length && !scope.labGroups.includes(student.labGroup || '')) return false;
      if (scope.courseIds.length && !scope.courseIds.includes(student.courseId || '')) return false;
    }
    return true;
  }
  // General material needs an explicit audience scope.
  const scopeType = audience.scopeType || 'general';
  if (scopeType === 'institution') return collegeOwns(student.collegeId, material.collegeId);
  if (scopeType === 'school') return Boolean(student.schoolId && material.schoolId === student.schoolId);
  if (scopeType === 'department') return Boolean(student.courseId && material.courseId === student.courseId);
  return Boolean(student.courseId && material.courseId === student.courseId);
}

const generalScope = (req, body) => {
  const scopeType = ['department', 'school', 'institution'].includes(body.audienceScope) ? body.audienceScope : '';
  if (!scopeType) return { error: { status: 400, message: 'General material needs an explicit department, school or institution audience' } };
  if (req.user.role === 'hod' && scopeType !== 'department') {
    return { error: { status: 403, message: 'HOD may publish only department-wide general material' } };
  }
  if (req.user.role === 'faculty') {
    return { error: { status: 403, message: 'Faculty may publish subject-specific material within an approved allocation only' } };
  }
  if (scopeType === 'department' && req.user.role !== 'hod' && req.user.role !== 'admin') {
    return { error: { status: 403, message: 'Not authorised for department-wide material' } };
  }
  if (scopeType === 'school' && !['dean', 'admin'].includes(req.user.role)) {
    return { error: { status: 403, message: 'Not authorised for school-wide material' } };
  }
  return {
    value: {
      scopeType,
      sections: [], labGroups: [], rollnos: [], courseIds: scopeType === 'department' ? [req.user.departmentId || text(body.courseId)] : [],
      batches: [], semesterIds: [], source: 'Explicit general audience', resolvedAt: new Date()
    }
  };
};

// Students a general (non-subject) material reaches, always inside the
// publisher's college. Department scope narrows to the course; institution and
// school scope cover the college (school further narrowed by schoolId).
async function generalRecipients(req, audience, schoolId = '') {
  const query = { collegeId: collegeIdQuery(collegeOf(req)) };
  if (audience.courseIds?.length) query.courseId = { $in: audience.courseIds };
  if (audience.scopeType === 'school' && schoolId) query.schoolId = schoolId;
  return Student.find(query).select('rollno name courseId semesterId section labGroup -_id').lean();
}

async function notifyRecipients(material, rollnos, actor) {
  if (material.notificationSent || !rollnos.length) return 0;
  let sent = 0;
  for (const rollno of [...new Set(rollnos)]) {
    await Notification.create({
      title: 'New study material',
      message: `${material.title}${material.subjectName ? ` · ${material.subjectName}` : ''}`,
      audience: 'student', recipient: rollno, category: 'general',
      link: `/student/materials?subjectId=${encodeURIComponent(material.subjectId || '')}`,
      recordId: String(material._id), collegeId: material.collegeId || 'MAIN', createdBy: actor
    });
    sent += 1;
  }
  return sent;
}

// GET /api/materials
export async function listMaterials(req, res) {
  try {
    if (req.user.role === 'student') {
      const query = await studentMaterialQuery(req.user.identifier);
      if (req.query.subjectId) query.subjectId = req.query.subjectId;
      const student = await Student.findOne({ rollno: req.user.identifier }).select('-password -__v').lean();
      const rows = await StudyMaterial.find(query).sort({ subjectId: 1, createdAt: -1 }).lean();
      const visible = [];
      for (const row of rows) if (await isMaterialVisible(row, student)) visible.push(row);
      const syllabi = (await enrolledSubjects(student))
        .filter((s) => s.syllabusUrl && (!req.query.subjectId || s.subjectId === req.query.subjectId))
        .map((s) => ({
          _id: `syllabus-${s.subjectId}`, kind: 'Syllabus', title: `${s.name} — syllabus`,
          subjectId: s.subjectId, subjectName: s.name, linkUrl: s.syllabusUrl,
          facultyName: 'Department', official: true
        }));
      return res.json([...syllabi, ...visible]);
    }
    const query = {};
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    res.json(await StudyMaterial.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch study material');
  }
}

/** POST /api/faculty/material-preview — same resolver as publication, no writes. */
export async function materialPreview(req, res) {
  try {
    const b = req.body;
    const subject = b.subjectId ? await Subject.findOne({ subjectId: b.subjectId }).lean() : null;
    if (b.subjectId && !subject) return res.status(404).json({ message: 'Subject not found' });
    if (req.user.role === 'faculty' && !subject) {
      return res.status(400).json({ message: 'Choose an authorized subject' });
    }
    let resolved;
    if (subject) {
      resolved = await resolveRecipients({
        facultyId: req.user.identifier, subjectId: subject.subjectId,
        semesterId: subject.semesterId, section: text(b.section),
        labGroup: text(b.labGroup), batch: text(b.batch), rollnos: b.rollnos,
        isElective: subject.type === 'Elective'
      });
      if (resolved.error) return res.status(resolved.error.status).json({ message: resolved.error.message });
    } else {
      const g = generalScope(req, b);
      if (g.error) return res.status(g.error.status).json({ message: g.error.message });
      const students = await generalRecipients(req, g.value, req.user.schoolId || '');
      resolved = { ...g.value, students, rollnos: students.map((s) => s.rollno) };
    }
    res.json({
      subjectId: subject?.subjectId || '', subjectName: subject?.name || '',
      semesterId: subject?.semesterId || '',
      sections: resolved.sections || [], labGroups: resolved.labGroups || [],
      scopeSource: resolved.source || resolved.scopeType,
      eligibleCount: resolved.students.length,
      students: resolved.students.map((s) => ({
        rollno: s.rollno, name: s.name, section: s.section || '', labGroup: s.labGroup || '',
        courseId: s.courseId || '', batch: s.session || ''
      }))
    });
  } catch (error) {
    sendError(res, error, 'Could not preview recipients');
  }
}

// POST /api/materials (multipart)
export const createMaterial = [
  uploadMaterial.single('file'),
  async (req, res) => {
    try {
      const { title, subjectId, description } = req.body;
      const kind = KINDS.includes(req.body.kind) ? req.body.kind : (req.file ? 'Notes' : 'Link');
      const linkUrl = text(req.body.linkUrl);
      if (!text(title)) { discard(req.file); return res.status(400).json({ message: 'Title is required' }); }
      if (!req.file && !isHttp(linkUrl)) { discard(req.file); return res.status(400).json({ message: 'Attach a file or give a valid http(s) link' }); }
      if (linkUrl && !isHttp(linkUrl)) { discard(req.file); return res.status(400).json({ message: 'Links must start with http:// or https://' }); }

      const subject = subjectId ? await Subject.findOne({ subjectId }).lean() : null;
      if (subjectId && !subject) { discard(req.file); return res.status(404).json({ message: 'Subject not found' }); }

      let audience;
      let rollnos = [];
      let allocationIds = [];
      if (subject) {
        const resolved = await resolveRecipients({
          facultyId: req.user.identifier, subjectId: subject.subjectId,
          semesterId: subject.semesterId, section: text(req.body.section),
          labGroup: text(req.body.labGroup), batch: text(req.body.batch), rollnos: req.body.rollnos,
          isElective: subject.type === 'Elective'
        });
        if (resolved.error) { discard(req.file); return res.status(resolved.error.status).json({ message: resolved.error.message }); }
        audience = {
          scopeType: 'allocation',
          sections: resolved.sections || [], labGroups: resolved.labGroups || [],
          rollnos: resolved.rollnos || [], courseIds: resolved.courseIds || [],
          batches: [], semesterIds: [subject.semesterId],
          source: resolved.source || 'TeachingAllocation', resolvedAt: new Date()
        };
        rollnos = resolved.rollnos || [];
        allocationIds = (resolved.allocations || []).map((a) => String(a._id));
      } else {
        const g = generalScope(req, req.body);
        if (g.error) { discard(req.file); return res.status(g.error.status).json({ message: g.error.message }); }
        audience = g.value;
        rollnos = (await generalRecipients(req, audience, req.user.schoolId || '')).map((s) => s.rollno);
      }

      const faculty = await Faculty.findOne({ facultyId: req.user.identifier }).select('name departmentId schoolId collegeId -_id').lean();
      const published = req.body.published !== 'false' && req.body.published !== false;
      const doc = await StudyMaterial.create({
        title: text(title), description: text(description), kind, linkUrl,
        subjectId: subject?.subjectId || '', subjectName: subject?.name || '',
        section: audience.sections.length === 1 ? audience.sections[0] : (audience.sections.length > 1 ? ALL_ASSIGNED : ''),
        labGroup: audience.labGroups.length ? audience.labGroups[0] : '',
        published, publishedAt: published ? new Date() : null,
        audience, allocationIds,
        semesterId: subject?.semesterId || '',
        courseId: subject ? (audience.courseIds[0] || faculty?.departmentId || req.user.departmentId || '') : (audience.courseIds[0] || ''),
        schoolId: faculty?.schoolId || req.user.schoolId || '',
        collegeId: faculty?.collegeId || req.user.collegeId || collegeOf(req),
        facultyId: req.user.identifier,
        facultyName: faculty?.name || req.user.name,
        fileName: req.file?.originalname || '',
        fileUrl: req.file ? `/uploads/${req.file.filename}` : '',
        fileSize: req.file?.size || 0,
        createdBy: req.user.identifier, updatedBy: req.user.identifier
      });
      if (published) {
        // Notify first: notifyRecipients skips a material already marked as
        // sent, so marking it before the call meant nobody was ever told (N1).
        await notifyRecipients(doc, rollnos, req.user.identifier);
        doc.notificationSent = true;
        await doc.save();
      }
      emitSync(published ? 'material.published' : 'material.created', {
        users: [doc.facultyId, ...rollnos],
        roles: ['hod']
      }, { resourceId: doc._id, version: 1 });
      await recordAuthority(req, {
        action: published ? 'material-published' : 'material-draft',
        entityType: 'StudyMaterial', entityId: String(doc._id),
        decisionBy: req.user.identifier, toStatus: published ? 'Published' : 'Draft',
        comment: `${audience.scopeType} · ${rollnos.length} eligible student(s)`
      });
      res.status(201).json({ ...doc.toObject(), eligibleCount: rollnos.length });
    } catch (error) {
      discard(req.file);
      sendError(res, error, 'Could not upload study material');
    }
  }
];

// PUT /api/materials/:id/publish { published, section?, labGroup?, rollnos? }
export async function publishMaterial(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Material not found' });
    const query = { _id: req.params.id, archived: { $ne: true } };
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    const doc = await StudyMaterial.findOne(query);
    if (!doc) return res.status(404).json({ message: 'Material not found' });

    const published = Boolean(req.body.published);
    let rollnos = [];
    if (published) {
      // Revalidate current authority before every publication / republish.
      const subject = doc.subjectId ? await Subject.findOne({ subjectId: doc.subjectId }).lean() : null;
      if (doc.subjectId && !subject) return res.status(404).json({ message: 'Subject not found' });
      if (subject) {
        const resolved = await resolveRecipients({
          facultyId: doc.facultyId, subjectId: subject.subjectId, semesterId: subject.semesterId,
          section: req.body.section !== undefined ? text(req.body.section) : doc.audience?.sections?.[0] || '',
          labGroup: req.body.labGroup !== undefined ? text(req.body.labGroup) : doc.audience?.labGroups?.[0] || '',
          batch: text(req.body.batch), rollnos: req.body.rollnos || doc.audience?.rollnos || null,
          isElective: subject.type === 'Elective'
        });
        if (resolved.error) return res.status(resolved.error.status).json({ message: resolved.error.message });
        doc.audience = {
          scopeType: 'allocation', sections: resolved.sections || [], labGroups: resolved.labGroups || [],
          rollnos: resolved.rollnos || [], courseIds: resolved.courseIds || [], batches: [],
          semesterIds: [subject.semesterId], source: resolved.source || 'TeachingAllocation', resolvedAt: new Date()
        };
        doc.allocationIds = (resolved.allocations || []).map((a) => String(a._id));
        doc.section = doc.audience.sections.length === 1 ? doc.audience.sections[0] : (doc.audience.sections.length > 1 ? ALL_ASSIGNED : '');
        rollnos = resolved.rollnos || [];
      } else {
        const g = generalScope(req, req.body);
        if (g.error) return res.status(g.error.status).json({ message: g.error.message });
        doc.audience = g.value;
        rollnos = (await generalRecipients(req, g.value, doc.schoolId || '')).map((s) => s.rollno);
      }
      if (!doc.published || !doc.notificationSent) {
        await notifyRecipients(doc, rollnos, req.user.identifier);
        doc.notificationSent = true;
      }
      doc.publishedAt = new Date();
    }
    doc.published = published;
    doc.updatedBy = req.user.identifier;
    await doc.save();
    emitSync(published ? 'material.published' : 'material.unpublished', {
      users: [doc.facultyId, ...rollnos], roles: ['hod']
    }, { resourceId: doc._id, version: Date.now() });
    await recordAuthority(req, {
      action: published ? 'material-published' : 'material-unpublished',
      entityType: 'StudyMaterial', entityId: String(doc._id),
      decisionBy: req.user.identifier, toStatus: published ? 'Published' : 'Unpublished',
      comment: published ? `${rollnos.length} eligible student(s)` : 'Visibility removed'
    });
    res.json({ ...doc.toObject(), eligibleCount: rollnos.length });
  } catch (error) {
    sendError(res, error, 'Could not update material');
  }
}

export async function updateMaterial(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Material not found' });
    const query = { _id: req.params.id };
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    const doc = await StudyMaterial.findOne(query);
    if (!doc) return res.status(404).json({ message: 'Material not found' });
    const before = doc.toObject();
    for (const key of ['title', 'description', 'kind', 'linkUrl', 'published']) {
      if (req.body[key] !== undefined) doc[key] = req.body[key];
    }
    if (req.body.linkUrl && !isHttp(req.body.linkUrl)) return res.status(400).json({ message: 'Links must start with http:// or https://' });
    doc.updatedBy = req.user.identifier;
    if (req.body.published !== undefined) doc.publishedAt = doc.published ? (doc.publishedAt || new Date()) : null;
    await doc.save();
    emitSync('material.updated', {
      roles: ['student', 'hod'], departments: [doc.courseId || req.user.departmentId]
    }, { resourceId: doc._id, version: Date.now() });
    await recordAuthority(req, {
      action: 'material-updated', entityType: 'StudyMaterial', entityId: String(doc._id),
      decisionBy: req.user.identifier, fromStatus: before.published ? 'Published' : 'Draft',
      toStatus: doc.published ? 'Published' : 'Draft', comment: req.body.note || 'Material details updated'
    });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update material');
  }
}

export async function removeMaterial(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Material not found' });
    const query = { _id: req.params.id };
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') query.courseId = req.user.departmentId;
    const doc = await StudyMaterial.findOneAndDelete(query);
    if (!doc) return res.status(404).json({ message: 'Material not found' });
    emitSync('material.deleted', {
      roles: ['student', 'hod'], departments: [doc.courseId || req.user.departmentId]
    }, { resourceId: doc._id, version: Date.now() });
    await recordAuthority(req, {
      action: 'material-deleted', entityType: 'StudyMaterial', entityId: String(doc._id),
      decisionBy: req.user.identifier, fromStatus: doc.published ? 'Published' : 'Draft', toStatus: 'Deleted'
    });
    res.json({ message: 'Material removed' });
  } catch (error) {
    sendError(res, error, 'Could not remove material');
  }
}
