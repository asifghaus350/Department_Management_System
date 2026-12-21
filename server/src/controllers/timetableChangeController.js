import mongoose from 'mongoose';
import {
  createChangeRequest, correctChangeRequest, submitChangeRequest,
  reviewChangeRequest, assignSubstitute, substituteRespond,
  withdrawChangeRequest, reverseChangeRequest, previewChangeRequest,
  listChanges, studentVisibleChanges, enrichChanges, fail, deanCourseIds
} from '../services/timetableChangeService.js';
import TimetableChange from '../models/TimetableChange.js';
import Faculty from '../models/Faculty.js';
import { collegeIdQuery, collegeOwns, resolveCollegeId } from '../middleware/collegeScope.js';
import { sendError } from '../utils/crud.js';

const callerCollege = (req) => resolveCollegeId(req.collegeId ?? req.user?.collegeId);

function sendChangeError(res, error, fallback) {
  if (error.status) {
    const body = { success: false, message: error.message };
    if (error.code) body.code = error.code;
    if (error.extra && typeof error.extra === 'object') {
      for (const [key, value] of Object.entries(error.extra)) {
        if (value !== undefined) body[key] = value;
      }
    }
    return res.status(error.status).json(body);
  }
  return sendError(res, error, fallback);
}

export async function createChange(req, res) {
  try {
    const doc = await createChangeRequest(req, req.body || {});
    res.status(201).json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not create timetable change request');
  }
}

export async function correctChange(req, res) {
  try {
    const doc = await correctChangeRequest(req, req.params.id, req.body || {});
    res.json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not update timetable change request');
  }
}

export async function submitChange(req, res) {
  try {
    const doc = await submitChangeRequest(req, req.params.id);
    res.json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not submit timetable change request');
  }
}

export async function reviewChange(req, res) {
  try {
    const doc = await reviewChangeRequest(req, req.params.id, req.body || {});
    res.json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not review timetable change request');
  }
}

export async function assignChangeSubstitute(req, res) {
  try {
    const doc = await assignSubstitute(req, req.params.id, req.body || {});
    res.json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not assign substitute');
  }
}

export async function respondSubstitute(req, res) {
  try {
    const doc = await substituteRespond(req, req.params.id, req.body || {});
    res.json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not record substitute response');
  }
}

export async function withdrawChange(req, res) {
  try {
    const doc = await withdrawChangeRequest(req, req.params.id, req.body || {});
    res.json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not withdraw timetable change request');
  }
}

export async function reverseChange(req, res) {
  try {
    const doc = await reverseChangeRequest(req, req.params.id, req.body || {});
    res.json(doc);
  } catch (error) {
    sendChangeError(res, error, 'Could not reverse timetable change');
  }
}

export async function previewChange(req, res) {
  try {
    const payload = req.method === 'GET' ? { ...(req.query || {}) } : { ...(req.body || {}) };
    const result = await previewChangeRequest(req, payload);
    res.json({
      ok: result.ok,
      conflicts: result.conflicts.map(({ peerId, peerChangeId, ...safe }) => safe),
      warnings: result.warnings.map(({ peerId, ...safe }) => safe),
      alternatives: result.alternatives,
      configuration: result.configuration,
      eligibleStudents: result.eligibleStudents,
      facultyIds: result.facultyIds
    });
  } catch (error) {
    sendChangeError(res, error, 'Could not preview timetable change');
  }
}

export async function listChangeRequests(req, res) {
  try {
    const result = await listChanges(req, req.query || {});
    res.json({
      items: result.rows,
      total: result.total,
      page: result.page,
      limit: result.limit
    });
  } catch (error) {
    sendChangeError(res, error, 'Could not load timetable change requests');
  }
}

export async function getChangeRequest(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Timetable change not found' });
    const college = callerCollege(req);
    const doc = await TimetableChange.findById(req.params.id).lean();
    if (!doc || !collegeOwns(college, doc.collegeId)) {
      return res.status(404).json({ message: 'Timetable change not found' });
    }
    const role = req.actingRole || req.user?.role;
    if (role === 'faculty' && doc.requestedBy !== req.user.identifier
        && doc.substituteFacultyId !== req.user.identifier) {
      return res.status(404).json({ message: 'Timetable change not found' });
    }
    if (role === 'hod' && String(doc.courseId || '') !== String(req.user?.departmentId || '')) {
      return res.status(404).json({ message: 'Timetable change not found' });
    }
    if (role === 'dean') {
      const allowed = await deanCourseIds(req, college);
      if (!allowed.includes(String(doc.courseId || ''))) {
        return res.status(404).json({ message: 'Timetable change not found' });
      }
    }
    const [row] = await enrichChanges([doc], college);
    res.json(row);
  } catch (error) {
    sendChangeError(res, error, 'Could not load timetable change request');
  }
}

export async function listSubstituteCandidates(req, res) {
  try {
    const college = callerCollege(req);
    const rows = await Faculty.find({
      collegeId: collegeIdQuery(college),
      accountStatus: 'Active'
    }).select('facultyId name departmentId -_id').sort({ name: 1 }).lean();
    res.json(rows);
  } catch (error) {
    sendChangeError(res, error, 'Could not load faculty');
  }
}

export async function listStudentChanges(req, res) {
  try {
    const rows = await studentVisibleChanges(req, req.query || {});
    res.json(rows);
  } catch (error) {
    sendChangeError(res, error, 'Could not load timetable changes');
  }
}
