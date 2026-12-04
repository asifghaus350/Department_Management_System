import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';
import '../../styles/courses.css';

const EMPTY = {
  rollno: '', enroll: '', password: '', name: '', email: '', courseId: '', semesterId: '', dob: '', address: '',
  section: '', labGroup: '', admissionBatch: '', academicYear: '', enrolmentStatus: 'Active', enrolledOn: ''
};

const ENROLMENT_STATUSES = ['Active', 'Provisional', 'Suspended', 'Detained', 'Withdrawn', 'Graduated'];

const ALL = '__all__';
const UNASSIGNED = '__unassigned__';
const NO_SEMESTER = '__nosem__';

const naturalSort = (a, b) =>
  String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' }) ||
  String(a.semesterId || '').localeCompare(String(b.semesterId || ''), undefined, { numeric: true });

export default function Students() {
  const students = useFetch('/api/students');
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const [selCourse, setSelCourse] = useState('');
  const [selSem, setSelSem] = useState(ALL);
  const [courseQuery, setCourseQuery] = useState('');
  const [query, setQuery] = useState('');
  const [draft, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [busy, setBusy] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const createFromLink = searchParams.get('new') === '1';

  const studentList = students.data || [];
  const courseList = courses.data || [];
  const semesterList = semesters.data || [];

  const tree = useMemo(() => {
    const courseIds = new Set(courseList.map((c) => c.courseId));
    const semById = Object.fromEntries(semesterList.map((s) => [s.semesterId, s]));
    const semsByCourse = {};
    semesterList.forEach((s) => {
      if (courseIds.has(s.courseId)) (semsByCourse[s.courseId] ||= []).push(s);
    });
    Object.values(semsByCourse).forEach((list) => list.sort(naturalSort));
    const byCourse = {};
    studentList.forEach((st) => {
      const key = courseIds.has(st.courseId) ? st.courseId : UNASSIGNED;
      (byCourse[key] ||= []).push(st);
    });
    Object.values(byCourse).forEach((list) =>
      list.sort((a, b) => String(a.rollno).localeCompare(String(b.rollno), undefined, { numeric: true })));
    return { semById, semsByCourse, byCourse };
  }, [studentList, courseList, semesterList]);

  if (students.loading || courses.loading || semesters.loading) return <Loading />;
  if (students.error) return <ErrorBox message={students.error} onRetry={students.reload} />;

  const hasUnassigned = (tree.byCourse[UNASSIGNED] || []).length > 0;
  const validCourse = selCourse === UNASSIGNED ? hasUnassigned : courseList.some((c) => c.courseId === selCourse);
  const activeCourseId = validCourse ? selCourse : courseList[0]?.courseId || (hasUnassigned ? UNASSIGNED : '');
  const activeCourse = courseList.find((c) => c.courseId === activeCourseId);
  const courseStudents = tree.byCourse[activeCourseId] || [];

  // Semester bucket of a student inside the active course.
  const semKey = (st) => {
    const sem = tree.semById[st.semesterId];
    if (!sem) return NO_SEMESTER;
    if (activeCourseId !== UNASSIGNED && sem.courseId !== activeCourseId) return NO_SEMESTER;
    return sem.semesterId;
  };
  const countBySem = {};
  courseStudents.forEach((st) => { const k = semKey(st); countBySem[k] = (countBySem[k] || 0) + 1; });

  const courseSems = activeCourseId === UNASSIGNED
    ? semesterList.filter((s) => countBySem[s.semesterId]).sort(naturalSort)
    : tree.semsByCourse[activeCourseId] || [];
  const chips = [
    { semesterId: ALL, name: 'All', count: courseStudents.length },
    ...courseSems.map((s) => ({ ...s, count: countBySem[s.semesterId] || 0 })),
    ...(countBySem[NO_SEMESTER] ? [{ semesterId: NO_SEMESTER, name: 'No semester', count: countBySem[NO_SEMESTER] }] : [])
  ];
  const activeSem = chips.some((c) => c.semesterId === selSem) ? selSem : ALL;

  const q = query.trim().toLowerCase();
  const rows = courseStudents
    .filter((st) => activeSem === ALL || semKey(st) === activeSem)
    .filter((st) => !q || `${st.rollno} ${st.name} ${st.email || ''} ${st.enroll || ''}`.toLowerCase().includes(q));

  const cq = courseQuery.trim().toLowerCase();
  const shownCourses = cq
    ? courseList.filter((c) => `${c.courseId} ${c.name}`.toLowerCase().includes(cq))
    : courseList;

  const pickCourse = (id) => { setSelCourse(id); setSelSem(ALL); setQuery(''); };

  const newStudent = {
    ...EMPTY,
    courseId: activeCourse?.courseId || '',
    semesterId: activeSem !== ALL && activeSem !== NO_SEMESTER ? activeSem : ''
  };
  const editing = draft ?? (createFromLink ? newStudent : null);

  const openAdd = () => {
    setModalError('');
    setEditing(newStudent);
  };

  const closeEditor = () => {
    setEditing(null);
    setModalError('');
    if (createFromLink) {
      const params = new URLSearchParams(searchParams);
      params.delete('new');
      setSearchParams(params, { replace: true });
    }
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setModalError('');
    try {
      const payload = { ...editing };
      if (!payload.password && editing._id) delete payload.password;
      if (editing._id) await api.put(`/api/students/${editing._id}`, payload);
      else await api.post('/api/students', payload);
      if (!editing._id && editing.courseId) pickCourse(editing.courseId);
      closeEditor();
      students.reload();
    } catch (err) {
      setModalError(apiMessage(err, 'Could not save student'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/students/${deleting._id}`);
      setDeleting(null);
      students.reload();
    } catch (err) {
      setDeleting(null);
      setError(apiMessage(err, 'Could not delete student'));
    }
  };

  const semName = (id) => tree.semById[id]?.name || id || '—';

  const columns = [
    { key: 'rollno', label: 'Roll no', render: (row) => <span className="cs-subject-code">{row.rollno}</span> },
    {
      key: 'name', label: 'Student', render: (row) => (
        <div className="st-name">
          <span className="st-avatar">{(row.name || '?').charAt(0).toUpperCase()}</span>
          <div>
            <strong>{row.name}</strong>
            {row.enroll && <small>{row.enroll}</small>}
          </div>
        </div>
      )
    },
    { key: 'email', label: 'Email', render: (row) => row.email || <span className="cs-muted">—</span> },
    ...(activeSem === ALL ? [{
      key: 'semesterId', label: 'Semester', render: (row) => (
        semKey(row) === NO_SEMESTER
          ? <span className="st-warn">Not set</span>
          : semName(row.semesterId)
      )
    }] : []),
    ...(activeCourseId === UNASSIGNED ? [{ key: 'courseId', label: 'Course', render: (row) => row.courseId || <span className="st-warn">Not set</span> }] : []),
    {
      key: 'actions', label: 'Actions', render: (row) => (
        <div className="row-actions">
          <button className="btn small ghost" onClick={() => { setModalError(''); setEditing({ ...row, password: '' }); }}>Edit</button>
          <button className="btn small danger-ghost" onClick={() => setDeleting(row)}>Delete</button>
        </div>
      )
    }
  ];

  const modalSems = tree.semsByCourse[editing?.courseId] || [];

  return (
    <>
      <PageHeader
        title="Students"
        subtitle={`${studentList.length} students across ${courseList.length} departments`}
        action={<button className="btn primary" onClick={openAdd}>+ Add student</button>}
      />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <div className="cs-layout">
        <aside className="cs-courses">
          <input className="cs-search" placeholder="Search departments…" value={courseQuery} onChange={(e) => setCourseQuery(e.target.value)} />
          <div className="cs-course-list">
            {shownCourses.map((c) => (
              <button key={c._id} className={`cs-course ${c.courseId === activeCourseId ? 'active' : ''}`} onClick={() => pickCourse(c.courseId)}>
                <span className="cs-course-code">{c.courseId}</span>
                <span className="cs-course-body">
                  <strong>{c.name}</strong>
                  <small>{(tree.byCourse[c.courseId] || []).length} students</small>
                </span>
              </button>
            ))}
            {!shownCourses.length && <p className="cs-muted cs-pad">No departments match.</p>}
            {hasUnassigned && (
              <button className={`cs-course unassigned ${activeCourseId === UNASSIGNED ? 'active' : ''}`} onClick={() => pickCourse(UNASSIGNED)}>
                <span className="cs-course-code">?</span>
                <span className="cs-course-body">
                  <strong>Unassigned</strong>
                  <small>{tree.byCourse[UNASSIGNED].length} students without a department</small>
                </span>
              </button>
            )}
          </div>
        </aside>

        <section className="cs-detail">
          {!activeCourseId ? (
            <div className="cs-empty">
              <strong>No departments yet</strong>
              <p>Add courses from “Courses &amp; subjects” first, then add students.</p>
            </div>
          ) : (
            <>
              <header className="cs-detail-head">
                <div>
                  <div className="cs-title-row">
                    {activeCourse && <span className="cs-course-code lg">{activeCourse.courseId}</span>}
                    <h2>{activeCourse ? activeCourse.name : 'Unassigned students'}</h2>
                  </div>
                  <p>{courseStudents.length} students · {courseSems.length} semesters</p>
                </div>
                <input className="cs-search sm" placeholder="Search name, roll no, email…" value={query} onChange={(e) => setQuery(e.target.value)} />
              </header>

              <div className="cs-sem-bar">
                <div className="cs-sem-chips">
                  {chips.map((c) => (
                    <button
                      key={c.semesterId}
                      className={`cs-chip ${activeSem === c.semesterId ? 'active' : ''}`}
                      onClick={() => setSelSem(c.semesterId)}
                    >
                      {c.name}
                      <em>{c.count}</em>
                    </button>
                  ))}
                </div>
                <button className="btn small primary" onClick={openAdd}>+ Student</button>
              </div>

              <div className="cs-subjects">
                {rows.length ? (
                  <DataTable columns={columns} rows={rows} />
                ) : (
                  <div className="cs-empty sm">
                    <p>{q ? 'No students match your search.' : 'No students here yet.'}</p>
                    {!q && <button className="btn small primary" onClick={openAdd}>+ Add student</button>}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {editing && (
        <Modal title={editing._id ? 'Edit student' : 'Add student'} onClose={closeEditor} width={640}>
          <Alert type="error" message={modalError} onClose={() => setModalError('')} />
          <form onSubmit={save} className="form-grid">
            <Field label="Roll number"><input required value={editing.rollno} onChange={(e) => setEditing({ ...editing, rollno: e.target.value })} disabled={!!editing._id} /></Field>
            <Field label="Enrollment no"><input value={editing.enroll || ''} onChange={(e) => setEditing({ ...editing, enroll: e.target.value })} /></Field>
            <Field label="Name"><input required value={editing.name || ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            <Field label={editing._id ? 'New password (optional)' : 'Password'}>
              <input type="password" required={!editing._id} value={editing.password || ''} onChange={(e) => setEditing({ ...editing, password: e.target.value })} />
            </Field>
            <Field label="Email"><input type="email" value={editing.email || ''} onChange={(e) => setEditing({ ...editing, email: e.target.value })} /></Field>
            <Field label="Date of birth"><input type="date" value={editing.dob ? String(editing.dob).slice(0, 10) : ''} onChange={(e) => setEditing({ ...editing, dob: e.target.value })} /></Field>
            <Field label="Department / course">
              <select value={editing.courseId || ''} onChange={(e) => setEditing({ ...editing, courseId: e.target.value, semesterId: '' })}>
                <option value="">Select course</option>
                {courseList.map((c) => <option key={c._id} value={c.courseId}>{c.courseId} — {c.name}</option>)}
              </select>
            </Field>
            <Field label="Semester" hint={editing.courseId && !modalSems.length ? 'This course has no semesters yet.' : undefined}>
              <select value={editing.semesterId || ''} disabled={!editing.courseId} onChange={(e) => setEditing({ ...editing, semesterId: e.target.value })}>
                <option value="">{editing.courseId ? 'Select semester' : 'Pick a course first'}</option>
                {modalSems.map((s) => <option key={s._id} value={s.semesterId}>{s.name} ({s.semesterId})</option>)}
              </select>
            </Field>
            <Field label="Section"><input value={editing.section || ''} placeholder="e.g. A" onChange={(e) => setEditing({ ...editing, section: e.target.value })} /></Field>
            <Field label="Lab group"><input value={editing.labGroup || ''} placeholder="e.g. A2" onChange={(e) => setEditing({ ...editing, labGroup: e.target.value })} /></Field>
            <Field label="Admission batch"><input value={editing.admissionBatch || ''} placeholder="e.g. 2023-27" onChange={(e) => setEditing({ ...editing, admissionBatch: e.target.value })} /></Field>
            <Field label="Academic year"><input value={editing.academicYear || ''} placeholder="e.g. 2025-26" onChange={(e) => setEditing({ ...editing, academicYear: e.target.value })} /></Field>
            <Field label="Joined this semester on" hint="Classes before this date are not counted in attendance">
              <input type="date" value={editing.enrolledOn ? String(editing.enrolledOn).slice(0, 10) : ''} onChange={(e) => setEditing({ ...editing, enrolledOn: e.target.value || null })} />
            </Field>
            <Field label="Enrolment status">
              <select value={editing.enrolmentStatus || 'Active'} onChange={(e) => setEditing({ ...editing, enrolmentStatus: e.target.value })}>
                {ENROLMENT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Address"><input value={editing.address || ''} onChange={(e) => setEditing({ ...editing, address: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={closeEditor}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save student'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog message={`Delete ${deleting.name}? This cannot be undone.`} onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}
