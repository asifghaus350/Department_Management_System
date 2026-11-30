import Book from '../models/Book.js';
import BookIssue from '../models/BookIssue.js';
import { crudHandlers, sendError } from '../utils/crud.js';

export const books = crudHandlers(Book, 'title');

export async function listBooks(req, res) {
  try {
    const query = {};
    if (req.query.search) {
      const text = String(req.query.search).trim();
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
    const book = await Book.findById(bookId);
    if (!book) return res.status(404).json({ message: 'Book not found' });
    if (book.available <= 0) return res.status(400).json({ message: 'No copies available' });

    const Model = memberRole === 'faculty'
      ? (await import('../models/Faculty.js')).default
      : (await import('../models/Student.js')).default;
    const key = memberRole === 'faculty' ? 'facultyId' : 'rollno';
    const member = await Model.findOne({ [key]: memberId }).select('name -_id').lean();

    const issueDate = new Date();
    const dueDate = new Date(issueDate.getTime() + (Number(days) || 14) * 86400000);
    const doc = await BookIssue.create({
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

export async function returnBook(req, res) {
  try {
    const issue = await BookIssue.findById(req.params.id);
    if (!issue) return res.status(404).json({ message: 'Issue record not found' });
    if (issue.status === 'Returned') return res.status(400).json({ message: 'Book already returned' });

    const returnDate = new Date();
    const lateDays = Math.max(0, Math.ceil((returnDate - new Date(issue.dueDate)) / 86400000));
    issue.status = 'Returned';
    issue.returnDate = returnDate;
    issue.fine = lateDays * 10;
    await issue.save();

    await Book.findByIdAndUpdate(issue.bookId, { $inc: { available: 1 } });
    res.json({ ...issue.toObject(), lateDays });
  } catch (error) {
    sendError(res, error, 'Could not return book');
  }
}

export async function listIssues(req, res) {
  try {
    const query = {};
    if (req.query.status) query.status = req.query.status;
    if (req.user.role === 'student' || req.user.role === 'faculty') query.memberId = req.user.identifier;
    const rows = await BookIssue.find(query).sort({ createdAt: -1 }).lean();
    const overdue = rows.filter((r) => r.status === 'Issued' && new Date(r.dueDate) < new Date()).length;
    res.json({ rows, overdue });
  } catch (error) {
    sendError(res, error, 'Could not fetch issues');
  }
}

export async function libraryStats(req, res) {
  try {
    const [books, copies, issued, overdue] = await Promise.all([
      Book.countDocuments(),
      Book.aggregate([{ $group: { _id: null, total: { $sum: '$copies' } } }]),
      BookIssue.countDocuments({ status: 'Issued' }),
      BookIssue.countDocuments({ status: 'Issued', dueDate: { $lt: new Date() } })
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
