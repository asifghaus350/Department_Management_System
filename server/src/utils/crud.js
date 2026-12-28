import mongoose from 'mongoose';
import { collegeIdQuery } from '../middleware/collegeScope.js';

// A CastError on an _id field caused by a client-supplied string (usually a
// URL :id param or an id in the request body) means the record does not exist.
// Restricting to string values on _id paths avoids masking real server bugs
// such as passing an object, array or undefined as an internal lookup key.
function isInvalidObjectIdCast(error) {
  return error?.name === 'CastError'
    && error?.kind === 'ObjectId'
    && (error?.path === '_id' || String(error?.path || '').endsWith('._id'))
    && typeof error?.value === 'string';
}

export function sendError(res, error, fallback = 'Operation failed') {
  if (error.status) {
    return res.status(error.status).json(error.code
      ? { success: false, code: error.code, message: error.message }
      : { message: error.message });
  }
  if (error.code === 11000) {
    return res.status(409).json({ message: 'A record with this ID already exists' });
  }
  if (error.name === 'ValidationError') {
    return res.status(400).json({
      message: Object.values(error.errors).map((e) => e.message).join(', ')
    });
  }
  if (isInvalidObjectIdCast(error)) {
    return res.status(404).json({ message: 'Record not found' });
  }
  console.error(error);
  return res.status(500).json({ message: fallback });
}

// Validate :id before querying so generic CRUD routes never raise CastError.
function validIdParam(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404).json({ message: 'Record not found' });
    return false;
  }
  return true;
}

export function crudHandlers(Model, naturalKey) {
  const scoped = (req) => {
    const query = { ...(req.scopeFilter || {}) };
    // MAIN also owns records with no college (written before the field
    // existed), so null/missing must match too, not only ''.
    if (Model.schema.path('collegeId') && req.collegeId) {
      query.collegeId = collegeIdQuery(req.collegeId);
    }
    return query;
  };
  return {
    list: async (req, res) => {
      try {
        res.json(await Model.find(scoped(req)).select('-password').sort({ createdAt: -1 }).lean());
      } catch (error) {
        sendError(res, error, 'Could not fetch records');
      }
    },
    get: async (req, res) => {
      try {
        if (!validIdParam(req, res)) return;
        const doc = await Model.findOne({ _id: req.params.id, ...scoped(req) }).select('-password').lean();
        if (!doc) return res.status(404).json({ message: 'Record not found' });
        res.json(doc);
      } catch (error) {
        sendError(res, error, 'Could not fetch record');
      }
    },
    create: async (req, res) => {
      try {
        if (!req.body[naturalKey]) {
          return res.status(400).json({ message: `${naturalKey} is required` });
        }
        const data = { ...req.body };
        // Never allow a caller to select a different college through a
        // generic create endpoint. Legacy MAIN records remain compatible.
        if (Model.schema.path('collegeId')) {
          data.collegeId = req.collegeId || data.collegeId || 'MAIN';
        }
        const doc = await Model.create(data);
        res.status(201).json(doc);
      } catch (error) {
        sendError(res, error, 'Could not create record');
      }
    },
    update: async (req, res) => {
      try {
        if (!validIdParam(req, res)) return;
        const data = { ...req.body };
        if (Model.schema.path('collegeId')) delete data.collegeId;
        const doc = await Model.findOneAndUpdate({ _id: req.params.id, ...scoped(req) }, data, {
          new: true,
          runValidators: true
        }).select('-password').lean();
        if (!doc) return res.status(404).json({ message: 'Record not found' });
        res.json(doc);
      } catch (error) {
        sendError(res, error, 'Could not update record');
      }
    },
    remove: async (req, res) => {
      try {
        if (!validIdParam(req, res)) return;
        const doc = await Model.findOneAndDelete({ _id: req.params.id, ...scoped(req) });
        if (!doc) return res.status(404).json({ message: 'Record not found' });
        res.json({ message: 'Record deleted' });
      } catch (error) {
        sendError(res, error, 'Could not delete record');
      }
    }
  };
}
