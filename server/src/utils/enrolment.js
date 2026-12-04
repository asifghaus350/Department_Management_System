import Subject from '../models/Subject.js';
import ElectiveRegistration from '../models/ElectiveRegistration.js';

// Subjects a student is actually enrolled in for their current semester:
// every core subject plus electives the HOD approved.
export async function enrolledSubjectsFor(students) {
  const semesterIds = [...new Set(students.map((s) => s.semesterId).filter(Boolean))];
  const rollnos = students.map((s) => s.rollno);
  const [subjects, approved] = await Promise.all([
    Subject.find({ semesterId: { $in: semesterIds } }).sort({ subjectId: 1 }).lean(),
    ElectiveRegistration.find({ rollno: { $in: rollnos }, semesterId: { $in: semesterIds }, status: 'Approved' })
      .select('rollno subjectId -_id').lean()
  ]);
  return (student) => subjects.filter((s) => s.semesterId === student.semesterId && (
    s.type !== 'Elective' || approved.some((a) => a.rollno === student.rollno && a.subjectId === s.subjectId)
  ));
}

export async function enrolledSubjects(student) {
  return (await enrolledSubjectsFor([student]))(student);
}

// Is this student enrolled in the subject (current semester)?
export async function isEnrolledIn(student, subjectId) {
  return (await enrolledSubjects(student)).some((s) => s.subjectId === subjectId);
}
