import Bus from '../models/Bus.js';
import TransportPass from '../models/TransportPass.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import { crudHandlers, sendError } from '../utils/crud.js';

export const buses = crudHandlers(Bus, 'busNo');

export async function listBuses(req, res) {
  try {
    res.json(await Bus.find().sort({ busNo: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch buses');
  }
}

export async function applyPass(req, res) {
  try {
    const { busNo, startDate, endDate } = req.body;
    if (!busNo || !endDate) return res.status(400).json({ message: 'busNo and endDate are required' });
    const bus = await Bus.findOne({ busNo }).lean();
    if (!bus) return res.status(404).json({ message: 'Bus not found' });

    const isFaculty = req.user.role === 'faculty';
    const Model = isFaculty ? Faculty : Student;
    const key = isFaculty ? 'facultyId' : 'rollno';
    const member = await Model.findOne({ [key]: req.user.identifier }).select('name -_id').lean();

    const doc = await TransportPass.create({
      memberId: req.user.identifier,
      memberName: member?.name || req.user.name,
      memberRole: isFaculty ? 'faculty' : 'student',
      busNo,
      routeName: bus.routeName,
      startDate: startDate ? new Date(startDate) : new Date(),
      endDate: new Date(endDate),
      fee: Number(req.body.fee) || 0,
      status: 'Active'
    });
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not apply for pass');
  }
}

export async function listPasses(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.user.role === 'student' || req.user.role === 'faculty') query.memberId = req.user.identifier;
    res.json(await TransportPass.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch passes');
  }
}

export async function updatePass(req, res) {
  try {
    const { status, fee } = req.body;
    const data = {};
    if (status) data.status = status;
    if (fee !== undefined) data.fee = Number(fee) || 0;
    const doc = await TransportPass.findByIdAndUpdate(req.params.id, data, {
      new: true, runValidators: true
    }).lean();
    if (!doc) return res.status(404).json({ message: 'Pass not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update pass');
  }
}

export async function transportStats(req, res) {
  try {
    const [buses, active, total] = await Promise.all([
      Bus.countDocuments(),
      TransportPass.countDocuments({ status: 'Active' }),
      TransportPass.countDocuments()
    ]);
    res.json({ buses, active, total });
  } catch (error) {
    sendError(res, error, 'Could not load transport stats');
  }
}
