import bcrypt from 'bcryptjs';
import ImportBatch from '../models/ImportBatch.js';
import { reference, collegeOf, recordAuthority } from '../utils/authority.js';
import Student from '../models/Student.js';
import Semester from '../models/Semester.js';
import Subject from '../models/Subject.js';
import Marks from '../models/Marks.js';
import MarkSheet from '../models/MarkSheet.js';
import ResultPublication from '../models/ResultPublication.js';
import AcademicSession from '../models/AcademicSession.js';
import Course from '../models/Course.js';
import mongoose from 'mongoose';
import { crudHandlers, sendError } from '../utils/crud.js';
import { collegeQuery } from '../middleware/collegeScope.js';

// Academic sessions belong to one college. Delete goes through crudHandlers,
// which scopes by collegeId; "current" is per college.
export const sessions = crudHandlers(AcademicSession, 'sessionId');

export async function listSessionsWithMeta(req, res) {
  try {
    const college = collegeQuery(req);
    const rows = await AcademicSession.find({ collegeId: college }).sort({ startDate: -1 }).lean();
    // Counts for this college only: Subject has no college of its own, so it is
    // reached through Course.collegeId -> Semester.courseId -> Subject.semesterId.
    const courseIds = await Course.distinct('courseId', { collegeId: college });
    const semesterIds = await Semester.distinct('semesterId', { courseId: { $in: courseIds } });
    const subjectIds = await Subject.distinct('subjectId', { semesterId: { $in: semesterIds } });
    const [students, marks] = await Promise.all([
      Student.countDocuments({ collegeId: college }),
      Marks.countDocuments({ subjectId: { $in: subjectIds } })
    ]);
    const subjects = subjectIds.length;
    res.json({ rows, meta: { students, subjects, marks } });
  } catch (error) {
    sendError(res, error, 'Could not fetch sessions');
  }
}

export async function createSessionRecord(req, res) {
  try {
    const { sessionId, label, startDate, endDate, isCurrent, note } = req.body;
    if (!sessionId || !label) {
      return res.status(400).json({ message: 'sessionId and label are required' });
    }
    if (isCurrent) await AcademicSession.updateMany({ collegeId: collegeQuery(req) }, { isCurrent: false });
    const doc = await AcademicSession.create({
      collegeId: collegeOf(req),
      sessionId,
      label,
      startDate: startDate ? new Date(startDate) : undefined,
      endDate: endDate ? new Date(endDate) : undefined,
      isCurrent: !!isCurrent,
      note
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not create session');
  }
}

export async function updateSessionRecord(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Session not found' });
    const college = collegeQuery(req);
    if (!(await AcademicSession.exists({ _id: req.params.id, collegeId: college }))) {
      return res.status(404).json({ message: 'Session not found' });
    }
    const data = { ...req.body };
    delete data.collegeId;
    if (data.startDate) data.startDate = new Date(data.startDate);
    if (data.endDate) data.endDate = new Date(data.endDate);
    if (data.isCurrent) await AcademicSession.updateMany({ collegeId: college }, { isCurrent: false });
    const doc = await AcademicSession.findOneAndUpdate({ _id: req.params.id, collegeId: college }, data, {
      new: true,
      runValidators: true
    }).lean();
    if (!doc) return res.status(404).json({ message: 'Session not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update session');
  }
}

const text = (value) => (value === undefined || value === null ? '' : String(value).trim());
const gradeFor = (percentage) =>
  percentage >= 90 ? 'A+' : percentage >= 80 ? 'A' : percentage >= 70 ? 'B+' :
  percentage >= 60 ? 'B' : percentage >= 50 ? 'C' : percentage >= 35 ? 'D' : 'F';

export async function bulkStudents(req, res) {
  try {
    const rows = req.body.rows;
    if (!Array.isArray(rows) || !rows.length) {
      return res.status(400).json({ message: 'No rows provided' });
    }
    const defaultPassword = await bcrypt.hash(text(req.body.defaultPassword) || 'student123', 10);
    const existing = await Student.find({ rollno: { $in: rows.map((r) => text(r.rollno)) } })
      .select('rollno -_id')
      .lean();
    const existingIds = new Set(existing.map((s) => s.rollno));

    const toCreate = [];
    const skipped = [];
    for (const row of rows) {
      const rollno = text(row.rollno);
      if (!rollno || !text(row.name) || existingIds.has(rollno)) {
        skipped.push({ rollno: rollno || '(missing)', reason: !rollno ? 'Missing roll number' : !text(row.name) ? 'Missing name' : 'Already exists' });
        continue;
      }
      existingIds.add(rollno);
      const dob = text(row.dob);
      toCreate.push({
        rollno,
        collegeId: collegeOf(req),
        createdBy: req.user?.identifier || '',
        enroll: text(row.enroll),
        password: text(row.password) ? await bcrypt.hash(text(row.password), 10) : defaultPassword,
        name: text(row.name),
        email: text(row.email),
        phone: text(row.phone),
        courseId: text(row.courseId),
        semesterId: text(row.semesterId),
        section: text(row.section),
        session: text(row.session),
        dob: dob ? new Date(dob) : undefined,
        address: text(row.address)
      });
    }

    let created = 0;
    const errors = [];
    if (toCreate.length) {
      try {
        const result = await Student.insertMany(toCreate, { ordered: false });
        created = result.length;
      } catch (error) {
        created = error.insertedDocs?.length || 0;
        errors.push(error.message);
      }
    }
    if (skipped.length) {
      await ImportBatch.create({
        reference: reference('IMP'),
        collegeId: collegeOf(req),
        kind: 'students',
        fileName: String(req.body.fileName || ''),
        totalRows: rows.length,
        acceptedRows: created,
        rejectedRows: skipped.map((row, index) => ({
          row: index + 1,
          values: JSON.stringify(rows[index] || {}).slice(0, 500),
          reason: row.reason || 'Rejected by import validation'
        })),
        uploadedBy: req.user?.identifier || ''
      });
    }
    await recordAuthority(req, {
      action: 'bulk-import-students', entityType: 'ImportBatch', entityId: String(req.body.fileName || 'students'),
      decisionBy: req.user.identifier, toStatus: 'Imported',
      comment: `${created} created, ${skipped.length} rejected`
    });
    res.status(201).json({ created, skipped: skipped.length, skippedDetails: skipped.slice(0, 20), errors });
  } catch (error) {
    sendError(res, error, 'Could not import students');
  }
}

export async function bulkMarks(req, res) {
  try {
    const rows = req.body.rows;
    if (!Array.isArray(rows) || !rows.length) {
      return res.status(400).json({ message: 'No rows provided' });
    }
    const subjects = await Subject.find().select('subjectId name semesterId -_id').lean();
    const subjectMap = Object.fromEntries(subjects.map((s) => [s.subjectId, s]));
    const students = await Student.find().select('rollno name -_id').lean();
    const studentMap = Object.fromEntries(students.map((s) => [s.rollno, s.name]));

    const dirtySheets = new Map();
    let updated = 0;
    const skipped = [];

    for (const row of rows) {
      const rollno = text(row.rollno);
      const subjectId = text(row.subjectId);
      const obtained = Number(row.marksObtained ?? row.score);
      const max = Number(row.maxMarks || 100);
      const component = text(row.component) || 'final';
      if (!rollno || !subjectId || Number.isNaN(obtained) || Number.isNaN(max) || max <= 0 || !subjectMap[subjectId]) {
        skipped.push({ rollno: rollno || '(missing)', subjectId: subjectId || '(missing)', reason: 'Invalid marks row or unknown subject' });
        continue;
      }

      // Write into the existing mark-sheet flow so Results/SGPA stay in sync.
      let sheet = dirtySheets.get(subjectId);
      if (!sheet) {
        sheet = await MarkSheet.findOne({ subjectId });
        if (!sheet) {
          sheet = new MarkSheet({
            subjectId,
            semesterId: subjectMap[subjectId].semesterId,
            entries: [],
            status: 'Draft',
            updatedBy: req.user?.identifier || ''
          });
        }
        dirtySheets.set(subjectId, sheet);
      }
      sheet.semesterId = subjectMap[subjectId].semesterId;
      sheet.updatedBy = req.user?.identifier || '';
      let entry = sheet.entries.find((e) => e.rollno === rollno);
      if (!entry) {
        entry = { rollno, scores: new Map(), absent: false };
        sheet.entries.push(entry);
      }
      if (!entry.scores) entry.scores = new Map();
      entry.scores.set(component, obtained);

      const percentage = Math.round((obtained / max) * 1000) / 10;
      await Marks.findOneAndUpdate(
        { rollno, subjectId, session: text(row.session), examType: component },
        {
          $set: {
            rollno,
            subjectId,
            subjectName: text(row.subjectName) || subjectMap[subjectId].name || subjectId,
            studentName: text(row.studentName) || studentMap[rollno] || rollno,
            session: text(row.session),
            examType: component,
            marksObtained: obtained,
            maxMarks: max,
            percentage,
            grade: gradeFor(percentage),
            uploadedBy: req.user?.identifier || ''
          }
        },
        { upsert: true, new: true }
      );
      updated++;
    }

    for (const sheet of dirtySheets.values()) await sheet.save();

    if (skipped.length) {
      await ImportBatch.create({
        reference: reference('IMP'),
        collegeId: collegeOf(req),
        kind: 'marks',
        fileName: String(req.body.fileName || ''),
        totalRows: rows.length,
        acceptedRows: updated,
        rejectedRows: skipped.map((row, index) => ({
          row: index + 1,
          values: JSON.stringify(rows[index] || {}).slice(0, 500),
          reason: row.reason || 'Rejected by import validation'
        })),
        uploadedBy: req.user?.identifier || ''
      });
    }

    await recordAuthority(req, {
      action: 'bulk-import-marks', entityType: 'ImportBatch', entityId: String(req.body.fileName || 'marks'),
      decisionBy: req.user.identifier, toStatus: 'Imported',
      comment: `${updated} updated, ${skipped.length} rejected`
    });
    res.status(201).json({
      updated,
      skipped: skipped.length,
      skippedDetails: skipped.slice(0, 20),
      subjectsUpdated: dirtySheets.size,
      message: 'Marks imported into mark sheets'
    });
  } catch (error) {
    sendError(res, error, 'Could not import marks');
  }
}

// A student's marks come only from the published result (the same source as
// the Results page). Raw Marks rows can hold external marks, grades and
// withheld results that are not published yet, so they are never sent to a
// student. Withheld and still-pending rows of a publication are left out.
async function publishedMarksFor(rollno, subjectId) {
  const publications = await ResultPublication.find({ 'rows.rollno': rollno, published: { $ne: false } })
    .sort({ semesterId: 1 }).lean();
  return publications.flatMap((p) => (p.rows || [])
    .filter((r) => r?.rollno === rollno && (!subjectId || r.subjectId === subjectId))
    .filter((r) => !/withheld|^pending/i.test(String(r.status || '')))
    // Same rule as the Results page: a final-scope row without external marks
    // is still pending (a legacy marks-only row is complete).
    .filter((r) => {
      const legacy = r.totalMarks === undefined && r.marks !== undefined && r.marks !== null;
      const external = r.externalMarks ?? r.external;
      return legacy || p.scope !== 'final' || r.absent || (external !== undefined && external !== null);
    })
    .map((r) => ({
      rollno,
      semesterId: p.semesterId,
      subjectId: r.subjectId,
      scope: p.scope,
      totalMarks: r.totalMarks ?? r.marks ?? null,
      maxMarks: r.maxMarks ?? r.max ?? null,
      percentage: r.percentage ?? null,
      grade: r.grade || '',
      absent: Boolean(r.absent),
      status: 'Published',
      publishedAt: p.publishedAt
    })));
}

export async function listMarks(req, res) {
  try {
    if (req.user.role === 'student') {
      const subjectId = req.query.subjectId ? String(req.query.subjectId) : '';
      return res.json(await publishedMarksFor(req.user.identifier, subjectId));
    }
    const query = {};
    if (req.query.rollno) query.rollno = String(req.query.rollno);
    if (req.query.subjectId) query.subjectId = req.query.subjectId;
    if (req.query.session) query.session = req.query.session;
    const rows = await Marks.find(query).sort({ createdAt: -1 }).limit(2000).lean();
    res.json(rows);
  } catch (error) {
    sendError(res, error, 'Could not fetch marks');
  }
}

export async function promotionPreview(req, res) {
  try {
    const from = req.query.from;
    if (!from) return res.status(400).json({ message: 'from semester is required' });
    const students = await Student.find({ semesterId: from })
      .select('rollno name semesterId section session -_id')
      .sort({ rollno: 1 })
      .lean();
    const targets = await Semester.find().select('semesterId name courseId -_id').sort({ semesterId: 1 }).lean();
    res.json({ students, targets, count: students.length });
  } catch (error) {
    sendError(res, error, 'Could not preview promotion');
  }
}

export async function promoteStudents(req, res) {
  try {
    const { fromSemesterId, toSemesterId, session, section, targetSection, targetLabGroup } = req.body;
    if (!fromSemesterId || !toSemesterId) {
      return res.status(400).json({ message: 'fromSemesterId and toSemesterId are required' });
    }
    if (fromSemesterId === toSemesterId) {
      return res.status(400).json({ message: 'Select a different target class' });
    }
    const [fromSemester, toSemester] = await Promise.all([
      Semester.findOne({ semesterId: fromSemesterId }).lean(),
      Semester.findOne({ semesterId: toSemesterId }).lean()
    ]);
    if (!fromSemester || !toSemester) return res.status(404).json({ message: 'Source or target semester not found' });
    if (fromSemester.courseId && toSemester.courseId && fromSemester.courseId !== toSemester.courseId) {
      return res.status(400).json({ message: 'Target semester belongs to a different programme' });
    }
    const query = { semesterId: fromSemesterId };
    if (section) query.section = section;
    const update = { semesterId: toSemesterId };
    if (session) update.session = session;
    if (targetSection) update.section = targetSection;
    if (targetLabGroup) update.labGroup = targetLabGroup;
    // Remember where each student was, so the earlier record stays reachable.
    const result = await Student.updateMany(query, [
      {
        $set: {
          semesterHistory: {
            $concatArrays: [
              { $ifNull: ['$semesterHistory', []] },
              [{ semesterId: '$semesterId', section: '$section', labGroup: '$labGroup', academicYear: '$academicYear', until: '$$NOW' }]
            ]
          },
          ...Object.fromEntries(Object.entries(update).map(([k, v]) => [k, { $literal: v }]))
        }
      }
    ]);
    res.json({ message: 'Promotion completed', promoted: result.modifiedCount });
  } catch (error) {
    sendError(res, error, 'Could not promote students');
  }
}
