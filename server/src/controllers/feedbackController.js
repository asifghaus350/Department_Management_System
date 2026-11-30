import Feedback from '../models/Feedback.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import { sendError } from '../utils/crud.js';

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 && n <= 5 ? n : null;
};

export async function saveFeedback(req, res) {
  try {
    const { facultyId, subjectId, teaching, clarity, punctuality, communication, comments } = req.body;
    const ratings = {
      teaching: num(teaching), clarity: num(clarity),
      punctuality: num(punctuality), communication: num(communication)
    };
    if (!facultyId || Object.values(ratings).some((v) => v === null)) {
      return res.status(400).json({ message: 'Faculty and all four ratings (1–5) are required' });
    }
    const [faculty, student] = await Promise.all([
      Faculty.findOne({ facultyId }).select('name -_id').lean(),
      Student.findOne({ rollno: req.user.identifier }).select('name semesterId -_id').lean()
    ]);
    if (!faculty) return res.status(404).json({ message: 'Faculty not found' });

    const doc = await Feedback.findOneAndUpdate(
      { studentRollno: req.user.identifier, facultyId, subjectId: subjectId || '' },
      {
        $set: {
          studentRollno: req.user.identifier,
          studentName: student?.name || req.user.name,
          facultyId,
          facultyName: faculty.name,
          subjectId: subjectId || '',
          semesterId: student?.semesterId || '',
          ...ratings,
          comments: String(comments || '').trim()
        }
      },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not save feedback');
  }
}

export async function facultyForFeedback(req, res) {
  try {
    const query = req.user.role === 'hod' ? { departmentId: req.user.departmentId } : {};
    res.json(await Faculty.find(query).select('facultyId name departmentId -_id').sort({ name: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch faculty list');
  }
}

export async function listFeedback(req, res) {
  try {
    const query = {};
    if (req.user.role === 'student') query.studentRollno = req.user.identifier;
    else if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') {
      const faculty = await Faculty.find({ departmentId: req.user.departmentId }).select('facultyId -_id').lean();
      query.facultyId = { $in: faculty.map((f) => f.facultyId) };
    }
    res.json(await Feedback.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch feedback');
  }
}

export async function feedbackSummary(req, res) {
  try {
    const query = {};
    if (req.user.role === 'faculty') query.facultyId = req.user.identifier;
    else if (req.user.role === 'hod') {
      const faculty = await Faculty.find({ departmentId: req.user.departmentId }).select('facultyId -_id').lean();
      query.facultyId = { $in: faculty.map((f) => f.facultyId) };
    }
    const rows = await Feedback.find(query).lean();
    const groups = {};
    rows.forEach((row) => {
      const key = row.facultyId;
      (groups[key] ||= { facultyId: key, facultyName: row.facultyName, count: 0, teaching: 0, clarity: 0, punctuality: 0, communication: 0 }).count++;
      ['teaching', 'clarity', 'punctuality', 'communication'].forEach((k) => { groups[key][k] += Number(row[k]) || 0; });
    });
    const summary = Object.values(groups).map((g) => {
      const avg = (key) => g.count ? Math.round((g[key] / g.count) * 10) / 10 : 0;
      return {
        ...g,
        teaching: avg('teaching'), clarity: avg('clarity'),
        punctuality: avg('punctuality'), communication: avg('communication'),
        overall: Math.round(((avg('teaching') + avg('clarity') + avg('punctuality') + avg('communication')) / 4) * 10) / 10
      };
    }).sort((a, b) => b.overall - a.overall);
    res.json(summary);
  } catch (error) {
    sendError(res, error, 'Could not build feedback summary');
  }
}
