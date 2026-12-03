import mongoose from 'mongoose';
import Assignment from '../models/Assignment.js';
import FacultyAssignment from '../models/FacultyAssignment.js';
import Subject from '../models/Subject.js';
import Student from '../models/Student.js';
import { sendError } from '../utils/crud.js';
import fs from 'fs';
import path from 'path';
import { uploadAssignment, uploadDir } from '../config/upload.js';

// A due date is the last day on which work is accepted (until 23:59:59).
function isPastDeadline(dueDate) {
  if (!dueDate) return false;
  const end = new Date(dueDate);
  if (Number.isNaN(end.getTime())) return false;
  end.setHours(23, 59, 59, 999);
  return Date.now() > end.getTime();
}

export async function listAssignments(req, res) {
  try {
    if (req.user.role === 'student') {
      const rows = await Assignment.find({ rollno: req.user.identifier })
        .sort({ dueDate: 1, createdAt: -1 })
        .lean();
      return res.json(rows);
    }
    if (req.user.role === 'faculty') {
      const master = await FacultyAssignment.find({ createdBy: req.user.identifier })
        .select('_id -_id')
        .lean();
      const ids = master.map((m) => m._id);
      const rows = await Assignment.find({ facultyAssignmentId: { $in: ids } })
        .sort({ createdAt: -1 })
        .lean();
      return res.json(rows);
    }
    res.json(await Assignment.find().sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch assignments');
  }
}

export async function listMasterAssignments(req, res) {
  try {
    const query = req.user.role === 'faculty' ? { createdBy: req.user.identifier } : {};
    res.json(await FacultyAssignment.find(query).sort({ createdAt: -1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch assignments');
  }
}

export async function createAssignment(req, res) {
  try {
    const { subjectId, assignmentName, description, dueDate } = req.body;
    if (!subjectId || !assignmentName) {
      return res.status(400).json({ message: 'subjectId and assignmentName are required' });
    }
    const subject = await Subject.findOne({ subjectId }).lean();
    if (!subject) return res.status(404).json({ message: 'Subject not found' });

    const master = await FacultyAssignment.create({
      semesterId: subject.semesterId,
      subjectId,
      assignmentName,
      description,
      dueDate: dueDate ? new Date(dueDate) : undefined,
      createdBy: req.user.role === 'faculty' ? req.user.identifier : undefined
    });

    const students = await Student.find({ semesterId: subject.semesterId })
      .select('rollno -_id')
      .lean();
    if (students.length) {
      await Assignment.insertMany(
        students.map((student) => ({
          facultyAssignmentId: master._id,
          semesterId: subject.semesterId,
          rollno: student.rollno,
          subjectId,
          assignmentName,
          description,
          dueDate: master.dueDate,
          answer: '',
          completionStatus: 'Incomplete'
        }))
      );
    }

    res.status(201).json({ ...master.toObject(), studentsAssigned: students.length });
  } catch (error) {
    sendError(res, error, 'Could not create assignment');
  }
}

export async function updateAssignment(req, res) {
  try {
    const { answer, completionStatus } = req.body;
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Assignment not found' });
    const query = { _id: req.params.id };
    if (req.user.role === 'student') {
      query.rollno = req.user.identifier;
      const own = await Assignment.findOne(query).select('dueDate').lean();
      if (!own) return res.status(404).json({ message: 'Assignment not found' });
      if (isPastDeadline(own.dueDate)) {
        return res.status(403).json({ message: 'The submission deadline has passed' });
      }
    } else if (req.user.role === 'faculty') {
      const mine = await FacultyAssignment.find({ createdBy: req.user.identifier }).select('_id').lean();
      query.facultyAssignmentId = { $in: mine.map((m) => m._id) };
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ message: 'You do not have permission for this action' });
    }
    const doc = await Assignment.findOneAndUpdate(
      query,
      {
        ...(answer !== undefined ? { answer } : {}),
        ...(completionStatus !== undefined ? { completionStatus } : {})
      },
      { new: true, runValidators: true }
    ).lean();
    if (!doc) return res.status(404).json({ message: 'Assignment not found' });
    res.json(doc);
  } catch (error) {
    sendError(res, error, 'Could not update assignment');
  }
}

export const submitAssignmentFile = [
  uploadAssignment.single('file'),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: 'Please choose a PDF, DOC, DOCX, TXT, image or ZIP file' });
      const discard = () => fs.unlink(path.join(uploadDir, req.file.filename), () => {});
      const own = await Assignment.findOne({ _id: req.params.id, rollno: req.user.identifier })
        .select('dueDate').lean();
      if (!own) {
        discard();
        return res.status(404).json({ message: 'Assignment not found' });
      }
      if (isPastDeadline(own.dueDate)) {
        discard();
        return res.status(403).json({ message: 'The submission deadline has passed' });
      }
      const doc = await Assignment.findOneAndUpdate(
        { _id: req.params.id, rollno: req.user.identifier },
        {
          $set: {
            submissionFile: `/uploads/${req.file.filename}`,
            submissionName: req.file.originalname,
            submittedAt: new Date(),
            completionStatus: 'Complete'
          }
        },
        { new: true, runValidators: true }
      ).lean();
      if (!doc) return res.status(404).json({ message: 'Assignment not found' });
      res.json(doc);
    } catch (error) {
      sendError(res, error, 'Could not submit assignment file');
    }
  }
];

export async function removeAssignment(req, res) {
  try {
    const id = new mongoose.Types.ObjectId(req.params.id);
    await FacultyAssignment.findByIdAndDelete(id);
    await Assignment.deleteMany({ facultyAssignmentId: id });
    res.json({ message: 'Assignment deleted' });
  } catch (error) {
    sendError(res, error, 'Could not delete assignment');
  }
}
