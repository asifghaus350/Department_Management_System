import { randomBytes } from 'node:crypto';
import FeeStructure from '../models/FeeStructure.js';
import FeePayment from '../models/FeePayment.js';
import FeeAdjustment from '../models/FeeAdjustment.js';
import { endOfAcademicDay } from './academicTime.js';

// Fields of a fee structure that decide what a student owes (X8).
export const STRUCTURE_TERMS = ['session', 'heads', 'dueDate', 'installments', 'allowPartial', 'lateFinePerDay', 'maxLateFine', 'notes'];

/** The version of a fee structure that applied at a moment (null/undefined: the current one). */
export function structureAsOf(structure, at) {
  if (!structure || !at) return structure;
  const time = new Date(at).getTime();
  if (Number.isNaN(time)) return structure;
  const revision = [...(structure.revisions || [])]
    .filter((r) => r?.validUntil && new Date(r.validUntil).getTime() > time)
    .sort((a, b) => new Date(a.validUntil) - new Date(b.validUntil))[0];
  return revision ? { ...structure, ...revision } : structure;
}

/** When the student left a semester they are no longer in; null for the current one. */
export function leftSemesterAt(student, semesterId) {
  if (!student || !semesterId || student.semesterId === semesterId) return null;
  const left = (student.semesterHistory || []).filter((h) => h.semesterId === semesterId && h.until)
    .map((h) => new Date(h.until).getTime()).filter((t) => !Number.isNaN(t));
  return left.length ? new Date(Math.max(...left)) : null;
}

/** The fee structure that applies to this student for a semester (X8). */
export const structureForStudent = (structure, student) => structureAsOf(structure, leftSemesterAt(student, structure?.semesterId));

const DAY = 24 * 60 * 60 * 1000;
const sum = (rows, key = 'amount') => rows.reduce((n, r) => n + (Number(r[key]) || 0), 0);
// Collision-free enough for unique indexes: time order + 8 random hex chars.
const suffix = () => `${Date.now().toString(36).toUpperCase()}${randomBytes(4).toString('hex').toUpperCase()}`;

export const newReceiptNo = () => `RC-${new Date().getFullYear()}-${suffix()}`;
export const newAttemptRef = () => `PAY-${suffix()}`;

/**
 * Pure calculation: what a student owes for one semester.
 *  charges (heads) − approved scholarship/concession = net
 *  verified payments − refunds = retained
 *  balance = net + late fine − retained
 * With instalments, payments cover instalments in order and the late fine runs
 * from the due date of the first instalment that is not fully covered.
 */
export function computeFee(structure, payments, now = new Date(), adjustments = []) {
  if (!structure) {
    return { configured: false, total: 0, credits: 0, refunds: 0, net: 0, paid: 0, fine: 0, balance: 0, status: 'Not set', heads: [] };
  }
  const heads = (structure.heads || []).map((h) => ({ name: h.name, category: h.category || 'Other', amount: h.amount || 0 }));
  const total = sum(heads);
  const live = adjustments.filter((a) => a.status !== 'Cancelled');
  const credits = sum(live.filter((a) => a.type !== 'Refund'));
  const refunds = sum(live.filter((a) => a.type === 'Refund'));
  const net = Math.max(0, total - credits);
  const paid = sum(payments.filter((p) => p.status === 'Success'));
  const retained = paid - refunds;

  let dueDate = structure.dueDate;
  let installments = null;
  let current = null;
  if (structure.installments?.length) {
    // Credits reduce the plan from the last instalment backwards; payments fill it from the first.
    const plan = [...structure.installments].sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate))
      .map((i) => ({ label: i.label, dueDate: i.dueDate, amount: i.amount }));
    let creditLeft = credits;
    for (let i = plan.length - 1; i >= 0 && creditLeft > 0; i -= 1) {
      const cut = Math.min(plan[i].amount, creditLeft);
      plan[i].amount -= cut;
      creditLeft -= cut;
    }
    let pool = Math.max(0, retained);
    installments = plan.map((inst, index) => {
      const covered = Math.min(inst.amount, pool);
      pool -= covered;
      const remaining = inst.amount - covered;
      // Overdue after the end of the due day in the college time zone (B18).
      const overdue = remaining > 0 && now - endOfAcademicDay(inst.dueDate) > 0;
      return {
        index: index + 1,
        label: inst.label || `Instalment ${index + 1}`,
        dueDate: inst.dueDate,
        amount: inst.amount,
        paid: covered,
        remaining,
        status: remaining === 0 ? 'Paid' : covered > 0 ? 'Partial' : overdue ? 'Overdue' : 'Upcoming'
      };
    });
    current = installments.find((i) => i.remaining > 0) || null;
    if (current) dueDate = current.dueDate;
  }

  const outstanding = Math.max(0, net - retained);
  const daysLate = outstanding > 0 ? Math.max(0, Math.floor((now - new Date(dueDate)) / DAY)) : 0;
  let fine = 0;
  if (daysLate > 0 && structure.lateFinePerDay > 0) {
    fine = daysLate * structure.lateFinePerDay;
    if (structure.maxLateFine > 0) fine = Math.min(fine, structure.maxLateFine);
  }
  const balance = Math.max(0, net + fine - retained);
  let status = 'Paid';
  if (balance > 0) status = retained > 0 ? 'Partial' : 'Unpaid';
  if (balance > 0 && daysLate > 0) status = 'Overdue';

  return {
    configured: true,
    academicYear: structure.session || '',
    heads,
    total,
    credits,
    refunds,
    net,
    paid,
    fine,
    balance,
    excess: Math.max(0, retained - net - fine),
    daysLate,
    dueDate,
    finalDueDate: structure.dueDate,
    allowPartial: structure.allowPartial !== false,
    installments,
    currentInstallment: current && { ...current, remaining: current.remaining + fine },
    otherDues: current ? Math.max(0, balance - current.remaining - fine) : 0,
    status
  };
}

// Fee status of many students at once: { [rollno]: computeFee(...) }
/**
 * Fee still owed across every semester the student has studied (B6): the
 * current one, earlier placements (semesterHistory) and any semester they
 * have fee records for. Used where all dues must be clear (TC, Migration).
 */
export async function duesAcrossSemesters(student) {
  const [paid, adjusted] = await Promise.all([
    FeePayment.distinct('semesterId', { rollno: student.rollno }),
    FeeAdjustment.distinct('semesterId', { rollno: student.rollno })
  ]);
  const semesterIds = [...new Set([
    student.semesterId,
    ...(student.semesterHistory || []).map((h) => h.semesterId),
    ...paid, ...adjusted
  ].filter(Boolean))];
  const [structures, payments, adjustments] = await Promise.all([
    FeeStructure.find({ semesterId: { $in: semesterIds } }).lean(),
    FeePayment.find({ rollno: student.rollno, status: 'Success' }).lean(),
    FeeAdjustment.find({ rollno: student.rollno, status: 'Approved' }).lean()
  ]);
  const semesters = structures.map((structure) => {
    const own = (rows) => rows.filter((r) => r.semesterId === structure.semesterId);
    const fee = computeFee(structureForStudent(structure, student), own(payments), new Date(), own(adjustments));
    return { semesterId: structure.semesterId, balance: Number(fee?.balance) || 0 };
  }).filter((s) => s.balance > 0);
  return { balance: semesters.reduce((n, s) => n + s.balance, 0), semesters };
}

export async function feeStatusFor(students) {
  const semesterIds = [...new Set(students.map((s) => s.semesterId).filter(Boolean))];
  const rollnos = students.map((s) => s.rollno);
  const [structures, payments, adjustments] = await Promise.all([
    FeeStructure.find({ semesterId: { $in: semesterIds } }).lean(),
    FeePayment.find({ rollno: { $in: rollnos }, status: 'Success' }).lean(),
    FeeAdjustment.find({ rollno: { $in: rollnos }, status: 'Approved' }).lean()
  ]);
  const sMap = Object.fromEntries(structures.map((s) => [s.semesterId, s]));
  const mine = (rows, st) => rows.filter((p) => p.rollno === st.rollno && p.semesterId === st.semesterId);
  return Object.fromEntries(students.map((st) => [
    st.rollno,
    computeFee(sMap[st.semesterId], mine(payments, st), new Date(), mine(adjustments, st))
  ]));
}
