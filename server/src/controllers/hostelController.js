import HostelRoom from '../models/HostelRoom.js';
import HostelAllocation from '../models/HostelAllocation.js';
import HostelComplaint from '../models/HostelComplaint.js';
import Student from '../models/Student.js';
import mongoose from 'mongoose';
import { crudHandlers, sendError } from '../utils/crud.js';
import { collegeQuery } from '../middleware/collegeScope.js';
import { notifyDecision } from '../utils/notify.js';
import { collegeOf } from '../utils/authority.js';
import { getSettings } from '../utils/settings.js';

// Rooms, allocations and complaints belong to one college. Room
// create/update/delete go through crudHandlers, which scopes by collegeId.

export const rooms = crudHandlers(HostelRoom, 'roomNo');

export async function listRooms(req, res) {
  try {
    const rows = await HostelRoom.find({ collegeId: collegeQuery(req) }).sort({ roomNo: 1 }).lean();
    if (req.user.role !== 'student') return res.json(rows);
    // Students see free beds, never who sleeps where.
    res.json(rows.map(({ occupants = [], ...room }) => ({ ...room, occupied: occupants.length, available: Math.max(0, (room.capacity || 0) - occupants.length) })));
  } catch (error) {
    sendError(res, error, 'Could not fetch rooms');
  }
}

export async function allocateRoom(req, res) {
  try {
    const { rollno, roomNo, bedNo } = req.body;
    if (!rollno || !roomNo) return res.status(400).json({ message: 'rollno and roomNo are required' });
    const room = await HostelRoom.findOne({ roomNo, collegeId: collegeQuery(req) });
    if (!room) return res.status(404).json({ message: 'Room not found' });
    if (room.occupants.length >= room.capacity) {
      return res.status(400).json({ message: 'Room is full' });
    }
    const existing = await HostelAllocation.findOne({ rollno, status: 'Active' });
    if (existing) return res.status(400).json({ message: 'Student already has an active room' });

    const student = await Student.findOne({ rollno, collegeId: collegeQuery(req) }).select('name -_id').lean();
    if (!student) return res.status(404).json({ message: 'Student not found in this college' });
    const doc = await HostelAllocation.create({
      collegeId: collegeOf(req),
      rollno,
      studentName: student?.name || rollno,
      roomNo,
      hostelName: room.hostelName,
      bedNo: bedNo || String(room.occupants.length + 1)
    });
    room.occupants.push(rollno);
    if (room.occupants.length >= room.capacity) room.status = 'Full';
    await room.save();
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not allocate room');
  }
}

export async function deallocateRoom(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Allocation not found' });
    const allocation = await HostelAllocation.findOne({ _id: req.params.id, collegeId: collegeQuery(req) });
    if (!allocation) return res.status(404).json({ message: 'Allocation not found' });
    allocation.status = 'Left';
    allocation.checkOut = new Date();
    await allocation.save();
    await HostelRoom.updateOne(
      { roomNo: allocation.roomNo, collegeId: collegeQuery(req) },
      { $pull: { occupants: allocation.rollno }, $set: { status: 'Available' } }
    );
    res.json({ message: 'Room deallocated', allocation });
  } catch (error) {
    sendError(res, error, 'Could not deallocate room');
  }
}

export async function listAllocations(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.user.role === 'student') query.rollno = req.user.identifier;
    else query.collegeId = collegeQuery(req);
    res.json(await HostelAllocation.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch allocations');
  }
}

export async function createComplaint(req, res) {
  try {
    // A disabled service is hidden in the portal; the API refuses it too.
    const settings = await getSettings();
    if (settings.services?.hostel !== true) return res.status(403).json({ message: 'Hostel service is not enabled', code: 'SERVICE_DISABLED' });
    const { type, description } = req.body;
    // Checked here so the student gets a plain message, not a database error.
    const TYPES = HostelComplaint.schema.path('type').enumValues;
    if (!String(description || '').trim()) return res.status(400).json({ message: 'Describe the problem' });
    if (String(description).length > 1000) return res.status(400).json({ message: 'Keep the description under 1000 characters' });
    if (type && !TYPES.includes(type)) return res.status(400).json({ message: `Choose a complaint type: ${TYPES.join(', ')}` });
    // Only a resident can complain, and the room is the one allotted to them,
    // not whatever room number was typed.
    const allocation = await HostelAllocation.findOne({ rollno: req.user.identifier, status: 'Active', collegeId: collegeQuery(req) })
      .select('roomNo -_id').lean();
    if (!allocation) return res.status(403).json({ message: 'Only students with a hostel room can raise a hostel complaint', code: 'NO_HOSTEL_ROOM' });
    const student = await Student.findOne({ rollno: req.user.identifier }).select('name -_id').lean();
    const doc = await HostelComplaint.create({
      collegeId: collegeOf(req),
      rollno: req.user.identifier,
      studentName: student?.name || req.user.name,
      roomNo: allocation.roomNo,
      type: type || 'Other',
      description
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not submit complaint');
  }
}

export async function listComplaints(req, res) {
  try {
    const query = {};
    if (req.user.role === 'student') query.rollno = req.user.identifier;
    else query.collegeId = collegeQuery(req);
    if (req.query.status) query.status = req.query.status;
    res.json(await HostelComplaint.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch complaints');
  }
}

export async function resolveComplaint(req, res) {
  try {
    const { status, remark } = req.body;
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Complaint not found' });
    const before = await HostelComplaint.findOne({ _id: req.params.id, collegeId: collegeQuery(req) }).select('status').lean();
    const doc = await HostelComplaint.findOneAndUpdate(
      { _id: req.params.id, collegeId: collegeQuery(req) },
      { status, remark: remark || '' },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Complaint not found' });
    if (before && before.status !== doc.status && doc.status === 'Resolved') {
      await notifyDecision({
        recipient: doc.rollno,
        title: 'Hostel complaint resolved',
        message: `Your ${String(doc.type || 'hostel').toLowerCase()} complaint was resolved${doc.remark ? `: ${doc.remark}` : '.'}`,
        reference: `HC-${String(doc._id).slice(-6).toUpperCase()}`, link: '/student/hostel', recordId: String(doc._id),
        createdBy: req.user.identifier, collegeId: doc.collegeId || req.collegeId
      });
    }
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update complaint');
  }
}

export async function hostelStats(req, res) {
  try {
    const college = collegeQuery(req);
    const [rooms, occupied, active, openComplaints] = await Promise.all([
      HostelRoom.countDocuments({ collegeId: college }),
      HostelRoom.aggregate([{ $match: { collegeId: college } }, { $group: { _id: null, total: { $sum: { $size: '$occupants' } } } }]),
      HostelAllocation.countDocuments({ collegeId: college, status: 'Active' }),
      HostelComplaint.countDocuments({ collegeId: college, status: 'Open' })
    ]);
    res.json({ rooms, occupied: occupied[0]?.total || 0, active, openComplaints });
  } catch (error) {
    sendError(res, error, 'Could not load hostel stats');
  }
}
