import FeeStructure from '../models/FeeStructure.js';
import FeePayment from '../models/FeePayment.js';

const DAY = 24 * 60 * 60 * 1000;

export const newReceiptNo = () =>
  `RC-${new Date().getFullYear()}-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 90 + 10)}`;

// Pure calculation: what a student owes for one semester.
// Late fine runs from the day after the due date while any base fee is unpaid.
export function computeFee(structure, payments, now = new Date()) {
  if (!structure) {
    return { configured: false, total: 0, paid: 0, fine: 0, balance: 0, status: 'Not set' };
  }
  const total = structure.heads.reduce((n, h) => n + (h.amount || 0), 0);
  const paid = payments.filter((p) => p.status === 'Success').reduce((n, p) => n + p.amount, 0);
  const due = new Date(structure.dueDate);
  const daysLate = Math.max(0, Math.floor((now - due) / DAY));
  let fine = 0;
  if (daysLate > 0 && paid < total && structure.lateFinePerDay > 0) {
    fine = daysLate * structure.lateFinePerDay;
    if (structure.maxLateFine > 0) fine = Math.min(fine, structure.maxLateFine);
  }
  const balance = Math.max(0, total + fine - paid);
  let status = 'Paid';
  if (balance > 0) status = paid > 0 ? 'Partial' : 'Unpaid';
  if (balance > 0 && daysLate > 0) status = 'Overdue';
  return {
    configured: true,
    total,
    paid,
    fine,
    balance,
    daysLate,
    dueDate: structure.dueDate,
    status
  };
}

// Fee status of many students at once: { [rollno]: computeFee(...) }
export async function feeStatusFor(students) {
  const semesterIds = [...new Set(students.map((s) => s.semesterId).filter(Boolean))];
  const [structures, payments] = await Promise.all([
    FeeStructure.find({ semesterId: { $in: semesterIds } }).lean(),
    FeePayment.find({ rollno: { $in: students.map((s) => s.rollno) }, status: 'Success' }).lean()
  ]);
  const sMap = Object.fromEntries(structures.map((s) => [s.semesterId, s]));
  return Object.fromEntries(students.map((st) => [
    st.rollno,
    computeFee(
      sMap[st.semesterId],
      payments.filter((p) => p.rollno === st.rollno && p.semesterId === st.semesterId)
    )
  ]));
}
