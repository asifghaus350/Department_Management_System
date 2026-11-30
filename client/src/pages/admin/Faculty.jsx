import { useMemo, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader
} from '../../components/UI';
import '../../styles/courses.css';

const EMPTY = {
  facultyId: '', password: '', name: '', email: '', phone: '',
  departmentId: '', qualification: '', address: '', researchInterest: ''
};

const ALL = '__all__';
const UNASSIGNED = '__unassigned__';
const ALLOTTED = '__allotted__';
const NO_SUBJECTS = '__nosubjects__';

export default function Faculty() {
  const faculty = useFetch('/api/faculty');
  const allotments = useFetch('/api/allotments');
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const subjects = useFetch('/api/subjects');
  const [selDept, setSelDept] = useState('');
  const [selFilter, setSelFilter] = useState(ALL);
  const [deptQuery, setDeptQuery] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [allotForm, setAllotForm] = useState({ facultyId: '', subjectId: '', semesterId: '', courseId: '' });
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [busy, setBusy] = useState(false);

  const facultyList = faculty.data || [];
  const courseList = courses.data || [];
  const subjectList = subjects.data || [];
  const allotmentList = allotments.data || [];

  const tree = useMemo(() => {
    const deptIds = new Set(courseList.map((c) => c.courseId));
    const allottedIds = new Set(allotmentList.map((a) => a.facultyId));
    const byDept = {};
    facultyList.forEach((f) => {
      const key = deptIds.has(f.departmentId) ? f.departmentId : UNASSIGNED;
      (byDept[key] ||= []).push({ ...f, hasSubjects: allottedIds.has(f.facultyId) });
    });
    Object.values(byDept).forEach((list) =>
      list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base' })));
    return { byDept, allottedIds };
  }, [facultyList, courseList, allotmentList]);

  if (faculty.loading || courses.loading || semesters.loading || subjects.loading || allotments.loading) return <Loading />;
  if (faculty.error) return <ErrorBox message={faculty.error} onRetry={faculty.reload} />;

  const hasUnassigned = (tree.byDept[UNASSIGNED] || []).length > 0;
  const validDept = selDept === UNASSIGNED ? hasUnassigned : courseList.some((c) => c.courseId === selDept);
  const activeDeptId = validDept ? selDept : courseList[0]?.courseId || (hasUnassigned ? UNASSIGNED : '');
  const activeDept = courseList.find((c) => c.courseId === activeDeptId);
  const deptFaculty = tree.byDept[activeDeptId] || [];

  const filterKey = (f) => (f.hasSubjects ? ALLOTTED : NO_SUBJECTS);
  const countByFilter = {};
  deptFaculty.forEach((f) => { const k = filterKey(f); countByFilter[k] = (countByFilter[k] || 0) + 1; });
  const chips = [
    { id: ALL, name: 'All', count: deptFaculty.length },
    { id: ALLOTTED, name: 'Subjects allotted', count: countByFilter[ALLOTTED] || 0 },
    { id: NO_SUBJECTS, name: 'No subjects', count: countByFilter[NO_SUBJECTS] || 0 }
  ];
  const activeFilter = chips.some((c) => c.id === selFilter) ? selFilter : ALL;

  const q = query.trim().toLowerCase();
  const rows = deptFaculty
    .filter((f) => activeFilter === ALL || filterKey(f) === activeFilter)
    .filter((f) => !q || `${f.facultyId} ${f.name} ${f.email || ''} ${f.qualification || ''}`.toLowerCase().includes(q));

  const cq = deptQuery.trim().toLowerCase();
  const shownDepts = cq ? courseList.filter((c) => `${c.courseId} ${c.name}`.toLowerCase().includes(cq)) : courseList;

  const pickDept = (id) => { setSelDept(id); setSelFilter(ALL); setQuery(''); };

  const openAdd = () => {
    setModalError('');
    setEditing({ ...EMPTY, departmentId: activeDeptId === UNASSIGNED ? '' : activeDeptId || '' });
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setModalError('');
    try {
      const payload = { ...editing };
      if (!payload.password && editing._id) delete payload.password;
      if (editing._id) await api.put(`/api/faculty/${editing._id}`, payload);
      else await api.post('/api/faculty', payload);
      if (!editing._id && editing.departmentId) pickDept(editing.departmentId);
      setEditing(null);
      faculty.reload();
    } catch (err) {
      setModalError(apiMessage(err, 'Could not save faculty'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/faculty/${deleting._id}`);
      setDeleting(null);
      faculty.reload();
    } catch (err) {
      setDeleting(null);
      setError(apiMessage(err, 'Could not delete faculty'));
    }
  };

  const removeAllotment = async (id) => {
    try {
      await api.delete(`/api/allotments/${id}`);
      allotments.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not remove allotment'));
    }
  };

  const addAllotment = async (event) => {
    event.preventDefault();
    setError('');
    try {
      await api.post('/api/allotments', allotForm);
      setAllotForm({ facultyId: '', subjectId: '', semesterId: '', courseId: activeDeptId === UNASSIGNED ? '' : activeDeptId });
      allotments.reload();
    } catch (err) {
      setError(apiMessage(err, 'Could not allot subject'));
    }
  };

  const columns = [
    { key: 'facultyId', label: 'ID', render: (row) => <span className="cs-subject-code">{row.facultyId}</span> },
    {
      key: 'name', label: 'Faculty', render: (row) => (
        <div className="st-name">
          <span className="st-avatar">{(row.name || '?').charAt(0).toUpperCase()}</span>
          <div><strong>{row.name}</strong>{row.qualification && <small>{row.qualification}</small>}</div>
        </div>
      )
    },
    { key: 'email', label: 'Email', render: (row) => row.email || <span className="cs-muted">—</span> },
    { key: 'phone', label: 'Phone', render: (row) => row.phone || <span className="cs-muted">—</span> },
    {
      key: 'subjects', label: 'Subjects', render: (row) => row.hasSubjects
        ? <span className="badge success">Allotted</span>
        : <span className="st-warn">None</span>
    },
    {
      key: 'actions', label: 'Actions', render: (row) => (
        <div className="row-actions">
          <button className="btn small ghost" onClick={() => { setModalError(''); setEditing({ ...row, password: '' }); }}>Edit</button>
          <button className="btn small danger-ghost" onClick={() => setDeleting(row)}>Delete</button>
        </div>
      )
    }
  ];

  const allotmentColumns = [
    { key: 'facultyName', label: 'Faculty' },
    { key: 'subjectName', label: 'Subject' },
    { key: 'courseId', label: 'Course' },
    { key: 'semesterId', label: 'Semester' },
    { key: 'actions', label: '', render: (row) => (
      <button className="btn small danger-ghost" onClick={() => removeAllotment(row._id)}>Remove</button>
    ) }
  ];

  const deptFacultyOptions = activeDeptId === UNASSIGNED ? facultyList : deptFaculty;

  return (
    <>
      <PageHeader
        title="Faculty"
        subtitle={`${facultyList.length} faculty across ${courseList.length} departments`}
        action={<button className="btn primary" onClick={openAdd}>+ Add faculty</button>}
      />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <div className="cs-layout">
        <aside className="cs-courses">
          <input className="cs-search" placeholder="Search departments…" value={deptQuery} onChange={(e) => setDeptQuery(e.target.value)} />
          <div className="cs-course-list">
            {shownDepts.map((c) => (
              <button key={c._id} className={`cs-course ${c.courseId === activeDeptId ? 'active' : ''}`} onClick={() => pickDept(c.courseId)}>
                <span className="cs-course-code">{c.courseId}</span>
                <span className="cs-course-body">
                  <strong>{c.name}</strong>
                  <small>{(tree.byDept[c.courseId] || []).length} faculty</small>
                </span>
              </button>
            ))}
            {!shownDepts.length && <p className="cs-muted cs-pad">No departments match.</p>}
            {hasUnassigned && (
              <button className={`cs-course unassigned ${activeDeptId === UNASSIGNED ? 'active' : ''}`} onClick={() => pickDept(UNASSIGNED)}>
                <span className="cs-course-code">?</span>
                <span className="cs-course-body"><strong>Unassigned</strong><small>{tree.byDept[UNASSIGNED].length} faculty without a department</small></span>
              </button>
            )}
          </div>
        </aside>

        <section className="cs-detail">
          {!activeDeptId ? (
            <div className="cs-empty"><strong>No departments yet</strong><p>Add courses first, then add faculty.</p></div>
          ) : (
            <>
              <header className="cs-detail-head">
                <div>
                  <div className="cs-title-row">
                    {activeDept && <span className="cs-course-code lg">{activeDept.courseId}</span>}
                    <h2>{activeDept ? activeDept.name : 'Unassigned faculty'}</h2>
                  </div>
                  <p>{deptFaculty.length} faculty members</p>
                </div>
                <input className="cs-search sm" placeholder="Search name, ID, email…" value={query} onChange={(e) => setQuery(e.target.value)} />
              </header>

              <div className="cs-sem-bar">
                <div className="cs-sem-chips">
                  {chips.map((c) => (
                    <button key={c.id} className={`cs-chip ${activeFilter === c.id ? 'active' : ''}`} onClick={() => setSelFilter(c.id)}>
                      {c.name}<em>{c.count}</em>
                    </button>
                  ))}
                </div>
                <button className="btn small primary" onClick={openAdd}>+ Faculty</button>
              </div>

              <div className="cs-subjects">
                {rows.length ? <DataTable columns={columns} rows={rows} /> : (
                  <div className="cs-empty sm">
                    <p>{q ? 'No faculty match your search.' : 'No faculty here yet.'}</p>
                    {!q && <button className="btn small primary" onClick={openAdd}>+ Add faculty</button>}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <div className="section-heading"><h2>Subject allotments</h2><span>Assign subjects to faculty</span></div>
      <form className="inline-form" onSubmit={addAllotment}>
        <select required value={allotForm.facultyId} onChange={(e) => setAllotForm({ ...allotForm, facultyId: e.target.value })}>
          <option value="">Select faculty</option>
          {deptFacultyOptions.map((f) => <option key={f._id} value={f.facultyId}>{f.name}</option>)}
        </select>
        <select required value={allotForm.subjectId} onChange={(e) => {
          const subject = subjectList.find((s) => s.subjectId === e.target.value);
          setAllotForm({ ...allotForm, subjectId: e.target.value, semesterId: subject?.semesterId || '' });
        }}>
          <option value="">Select subject</option>
          {subjectList.map((s) => <option key={s._id} value={s.subjectId}>{s.name}</option>)}
        </select>
        <select value={allotForm.courseId} onChange={(e) => setAllotForm({ ...allotForm, courseId: e.target.value })}>
          <option value="">Course</option>
          {courseList.map((c) => <option key={c._id} value={c.courseId}>{c.courseId}</option>)}
        </select>
        <select value={allotForm.semesterId} onChange={(e) => setAllotForm({ ...allotForm, semesterId: e.target.value })}>
          <option value="">Semester</option>
          {semesters.data?.map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
        </select>
        <button className="btn primary">Allot</button>
      </form>
      <DataTable columns={allotmentColumns} rows={allotmentList} empty="No allotments yet" />

      {editing && (
        <Modal title={editing._id ? 'Edit faculty' : 'Add faculty'} onClose={() => setEditing(null)} width={640}>
          <Alert type="error" message={modalError} onClose={() => setModalError('')} />
          <form onSubmit={save} className="form-grid">
            <Field label="Faculty ID"><input required value={editing.facultyId} onChange={(e) => setEditing({ ...editing, facultyId: e.target.value })} disabled={!!editing._id} /></Field>
            <Field label="Name"><input required value={editing.name || ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            <Field label={editing._id ? 'New password (optional)' : 'Password'}>
              <input type="password" required={!editing._id} value={editing.password || ''} onChange={(e) => setEditing({ ...editing, password: e.target.value })} />
            </Field>
            <Field label="Email"><input type="email" value={editing.email || ''} onChange={(e) => setEditing({ ...editing, email: e.target.value })} /></Field>
            <Field label="Phone"><input value={editing.phone || ''} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} /></Field>
            <Field label="Department">
              <select value={editing.departmentId || ''} onChange={(e) => setEditing({ ...editing, departmentId: e.target.value })}>
                <option value="">Select department</option>
                {courseList.map((c) => <option key={c._id} value={c.courseId}>{c.courseId} — {c.name}</option>)}
              </select>
            </Field>
            <Field label="Qualification"><input value={editing.qualification || ''} onChange={(e) => setEditing({ ...editing, qualification: e.target.value })} /></Field>
            <Field label="Research interest"><input value={editing.researchInterest || ''} onChange={(e) => setEditing({ ...editing, researchInterest: e.target.value })} /></Field>
            <Field label="Address"><input value={editing.address || ''} onChange={(e) => setEditing({ ...editing, address: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save faculty'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog message={`Delete ${deleting.name}?`} onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}
