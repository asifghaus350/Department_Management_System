import mongoose from 'mongoose';
import Book from '../models/Book.js';
import BookIssue from '../models/BookIssue.js';
import { crudHandlers, sendError } from '../utils/crud.js';
import { collegeQuery } from '../middleware/collegeScope.js';
import { collegeOf } from '../utils/authority.js';
import { escapeRegex } from '../utils/validate.js';

// Books and issue records belong to one college. Book create/update/delete go
// through crudHandlers, which scopes by collegeId automatically.

export const books = crudHandlers(Book, 'title');

// Late fine: ₹10 for each started day after the due date. One rule for the
// fine charged on return and the fine a student sees while the book is
// still overdue (MA11).
export const FINE_PER_DAY = 10;
export function lateFine(dueDate, at = new Date()) {
  const lateDays = Math.max(0, Math.ceil((new Date(at) - new Date(dueDate)) / 86400000));
  return { lateDays, fine: lateDays * FINE_PER_DAY };
}

export async function listBooks(req, res) {
  try {
    const query = { collegeId: collegeQuery(req) };
    if (req.query.search) {
      // Escaped so characters such as ( or * search literally instead of
      // making an invalid regular expression (which answered 500).
      const text = escapeRegex(String(req.query.search).trim());
      query.$or = [
        { title: { $regex: text, $options: 'i' } },
        { author: { $regex: text, $options: 'i' } },
        { isbn: { $regex: text, $options: 'i' } },
        { category: { $regex: text, $options: 'i' } }
      ];
    }
    res.json(await Book.find(query).sort({ title: 1 }).lean());
  } catch (error) {
    sendError(res, error, 'Could not fetch books');
  }
}

export async function issueBook(req, res) {
  try {
    const { bookId, memberId, memberRole, days } = req.body;
    if (!bookId || !memberId || !memberRole) {
      return res.status(400).json({ message: 'bookId, memberId and memberRole are required' });
    }
    if (!mongoose.isValidObjectId(bookId)) return res.status(404).json({ message: 'Book not found' });
    const book = await Book.findOne({ _id: bookId, collegeId: collegeQuery(req) });
    if (!book) return res.status(404).json({ message: 'Book not found' });
    if (book.available <= 0) return res.status(400).json({ message: 'No copies available' });

    const Model = memberRole === 'faculty'
      ? (await import('../models/Faculty.js')).default
      : (await import('../models/Student.js')).default;
    const key = memberRole === 'faculty' ? 'facultyId' : 'rollno';
    const member = await Model.findOne({ [key]: memberId, collegeId: collegeQuery(req) }).select('name -_id').lean();
    if (!member) return res.status(404).json({ message: 'Member not found in this college' });

    const issueDate = new Date();
    const dueDate = new Date(issueDate.getTime() + (Number(days) || 14) * 86400000);
    const doc = await BookIssue.create({
      collegeId: collegeOf(req),
      bookId,
      title: book.title,
      memberId,
      memberName: member?.name || memberId,
      memberRole,
      issueDate,
      dueDate
    });
    book.available -= 1;
    await book.save();
    res.status(201).json(doc);
  } catch (error) {
    sendError(res, error, 'Could not issue book');
  }
}

// POST /api/library/return/:id: the library confirms it received the book.
// Atomic on status, so a double click cannot free the copy twice.
export async function returnBook(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Issue record not found' });
    const existing = await BookIssue.findOne({ _id: req.params.id, collegeId: collegeQuery(req) }).lean();
    if (!existing) return res.status(404).json({ message: 'Issue record not found' });
    if (existing.status === 'Returned') return res.status(400).json({ message: 'Book already returned' });

    const returnDate = new Date();
    const { lateDays, fine } = lateFine(existing.dueDate, returnDate);
    const issue = await BookIssue.findOneAndUpdate(
      { _id: existing._id, status: 'Issued' },
      { $set: { status: 'Returned', returnDate, fine, receivedBy: req.user.identifier } },
      { new: true }
    ).lean();
    if (!issue) return res.status(400).json({ message: 'Book already returned' });

    await Book.findByIdAndUpdate(issue.bookId, { $inc: { available: 1 } });
    res.json({ ...issue, lateDays });
  } catch (error) {
    sendError(res, error, 'Could not return book');
  }
}

export async function listIssues(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.user.role === 'student' || req.user.role === 'faculty') query.memberId = req.user.identifier;
    else query.collegeId = collegeQuery(req);
    const rows = await BookIssue.find(query).sort({ createdAt: -1 }).lean();
    const overdue = rows.filter((r) => r.status === 'Issued' && new Date(r.dueDate) < new Date()).length;
    res.json({ rows, overdue });
  } catch (error) {
    sendError(res, error, 'Could not fetch issues');
  }
}

export async function libraryStats(req, res) {
  try {
    const college = collegeQuery(req);
    const [books, copies, issued, overdue] = await Promise.all([
      Book.countDocuments({ collegeId: college }),
      Book.aggregate([{ $match: { collegeId: college } }, { $group: { _id: null, total: { $sum: '$copies' } } }]),
      BookIssue.countDocuments({ collegeId: college, status: 'Issued' }),
      BookIssue.countDocuments({ collegeId: college, status: 'Issued', dueDate: { $lt: new Date() } })
    ]);
    res.json({
      titles: books,
      copies: copies[0]?.total || 0,
      issued,
      available: (copies[0]?.total || 0) - issued,
      overdue
    });
  } catch (error) {
    sendError(res, error, 'Could not load library stats');
  }
}
