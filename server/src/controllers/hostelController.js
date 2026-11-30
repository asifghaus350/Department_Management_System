import HostelRoom from '../models/HostelRoom.js';
import HostelAllocation from '../models/HostelAllocation.js';
import HostelComplaint from '../models/HostelComplaint.js';
import Student from '../models/Student.js';
import { crudHandlers, sendError } from '../utils/crud.js';

export const rooms = crudHandlers(HostelRoom, 'roomNo');

export async function listRooms(req, res) {
  try {
    res.json(await HostelRoom.find().sort({ roomNo: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch rooms');
  }
}

export async function allocateRoom(req, res) {
  try {
    const { rollno, roomNo, bedNo } = req.body;
    if (!rollno || !roomNo) return res.status(400).json({ message: 'rollno and roomNo are required' });
    const room = await HostelRoom.findOne({ roomNo });
    if (!room) return res.status(404).json({ message: 'Room not found' });
    if (room.occupants.length >= room.capacity) {
      return res.status(400).json({ message: 'Room is full' });
    }
    const existing = await HostelAllocation.findOne({ rollno, status: 'Active' });
    if (existing) return res.status(400).json({ message: 'Student already has an active room' });

    const student = await Student.findOne({ rollno }).select('name -_id').lean();
    const doc = await HostelAllocation.create({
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
    const allocation = await HostelAllocation.findById(req.params.id);
    if (!allocation) return res.status(404).json({ message: 'Allocation not found' });
    allocation.status = 'Left';
    allocation.checkOut = new Date();
    await allocation.save();
    await HostelRoom.updateOne(
      { roomNo: allocation.roomNo },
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
    res.json(await HostelAllocation.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch allocations');
  }
}

export async function createComplaint(req, res) {
  try {
    const { roomNo, type, description } = req.body;
    if (!description) return res.status(400).json({ message: 'Description is required' });
    const student = await Student.findOne({ rollno: req.user.identifier }).select('name -_id').lean();
    const doc = await HostelComplaint.create({
      rollno: req.user.identifier,
      studentName: student?.name || req.user.name,
      roomNo: roomNo || '',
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
    if (req.query.status) query.status = req.query.status;
    res.json(await HostelComplaint.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch complaints');
  }
}

export async function resolveComplaint(req, res) {
  try {
    const { status, remark } = req.body;
    const doc = await HostelComplaint.findByIdAndUpdate(
      req.params.id,
      { status, remark: remark || '' },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Complaint not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update complaint');
  }
}

export async function hostelStats(req, res) {
  try {
    const [rooms, occupied, active, openComplaints] = await Promise.all([
      HostelRoom.countDocuments(),
      HostelRoom.aggregate([{ $group: { _id: null, total: { $sum: { $size: '$occupants' } } } }]),
      HostelAllocation.countDocuments({ status: 'Active' }),
      HostelComplaint.countDocuments({ status: 'Open' })
    ]);
    res.json({ rooms, occupied: occupied[0]?.total || 0, active, openComplaints });
  } catch (error) {
    sendError(res, error, 'Could not load hostel stats');
  }
}
