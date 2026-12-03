import { useMemo, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, ConfirmDialog, ErrorBox, Field, Loading, Modal, PageHeader } from '../../components/UI';
import '../../styles/courses.css';

const UNASSIGNED = '__unassigned__';
const NO_SEMESTER = '__nosem__';

const TYPES = {
  course: { label: 'Course', endpoint: '/api/courses', idKey: 'courseId' },
  semester: { label: 'Semester', endpoint: '/api/semesters', idKey: 'semesterId' },
  subject: { label: 'Subject', endpoint: '/api/subjects', idKey: 'subjectId' }
};

const naturalSort = (a, b) =>
  String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' }) ||
  String(a.semesterId || '').localeCompare(String(b.semesterId || ''), undefined, { numeric: true });

export default function Courses() {
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const subjects = useFetch('/api/subjects');

  const [selCourse, setSelCourse] = useState('');
  const [selSem, setSelSem] = useState('');
  const [courseQuery, setCourseQuery] = useState('');
  const [subjectQuery, setSubjectQuery] = useState('');
  const [editing, setEditing] = useState(null); // { type, data }
  const [deleting, setDeleting] = useState(null); // { type, data }
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [busy, setBusy] = useState(false);

  const courseList = courses.data || [];
  const semesterList = semesters.data || [];
  const subjectList = subjects.data || [];

  const tree = useMemo(() => {
    const courseIds = new Set(courseList.map((c) => c.courseId));
    const semIds = new Set(semesterList.map((s) => s.semesterId));
    const semsByCourse = {};
    semesterList.forEach((s) => {
      const key = courseIds.has(s.courseId) ? s.courseId : UNASSIGNED;
      (semsByCourse[key] ||= []).push(s);
    });
    Object.values(semsByCourse).forEach((list) => list.sort(naturalSort));
    const subsBySem = {};
    subjectList.forEach((s) => {
      const key = semIds.has(s.semesterId) ? s.semesterId : NO_SEMESTER;
      (subsBySem[key] ||= []).push(s);
    });
    return { semsByCourse, subsBySem };
  }, [courseList, semesterList, subjectList]);

  if (courses.loading || semesters.loading || subjects.loading) return <Loading />;
  const loadError = courses.error || semesters.error || subjects.error;
  if (loadError) {
    return <ErrorBox message={loadError} onRetry={() => { courses.reload(); semesters.reload(); subjects.reload(); }} />;
  }

  const reloadAll = () => { courses.reload(); semesters.reload(); subjects.reload(); };

  const orphanSubjects = tree.subsBySem[NO_SEMESTER] || [];
  const hasUnassigned = (tree.semsByCourse[UNASSIGNED] || []).length > 0 || orphanSubjects.length > 0;

  const courseStats = (courseId) => {
    const sems = tree.semsByCourse[courseId] || [];
    const subCount = sems.reduce((n, s) => n + (tree.subsBySem[s.semesterId] || []).length, 0)
      + (courseId === UNASSIGNED ? orphanSubjects.length : 0);
    return { semCount: sems.length, subCount };
  };

  // Resolve current selection (fall back to the first course / semester).
  const validCourse = selCourse === UNASSIGNED ? hasUnassigned : courseList.some((c) => c.courseId === selCourse);
  const activeCourseId = validCourse ? selCourse : courseList[0]?.courseId || (hasUnassigned ? UNASSIGNED : '');
  const activeCourse = courseList.find((c) => c.courseId === activeCourseId);
  const courseSems = tree.semsByCourse[activeCourseId] || [];
  const semChips = activeCourseId === UNASSIGNED && orphanSubjects.length
    ? [...courseSems, { semesterId: NO_SEMESTER, name: 'No semester', virtual: true }]
    : courseSems;
  const activeSem = semChips.find((s) => s.semesterId === selSem) || semChips[0];
  const semSubjects = activeSem ? (tree.subsBySem[activeSem.semesterId] || []) : [];
  const q = subjectQuery.trim().toLowerCase();
  const shownSubjects = q
    ? semSubjects.filter((s) => `${s.subjectId} ${s.name}`.toLowerCase().includes(q))
    : semSubjects;

  const cq = courseQuery.trim().toLowerCase();
  const shownCourses = cq
    ? courseList.filter((c) => `${c.courseId} ${c.name}`.toLowerCase().includes(cq))
    : courseList;

  const pickCourse = (id) => { setSelCourse(id); setSelSem(''); setSubjectQuery(''); };

  const openAdd = (type) => {
    setModalError('');
    if (type === 'course') setEditing({ type, data: { courseId: '', name: '', courseType: 'B.Tech', level: '' } });
    if (type === 'semester') {
      const next = courseSems.length + 1;
      const isSchool = activeCourse?.courseType === 'School';
      setEditing({
        type,
        data: {
          semesterId: '',
          name: isSchool ? 'Class 5 – A' : `Semester ${next}`,
          courseId: activeCourse?.courseId || '',
          kind: isSchool ? 'Session' : 'Semester',
          session: isSchool ? '2026-27' : '',
          section: isSchool ? 'A' : '',
          grade: isSchool ? '5' : ''
        }
      });
    }
    if (type === 'subject') {
      setEditing({
        type,
        data: {
          subjectId: '', name: '', semesterId: activeSem && !activeSem.virtual ? activeSem.semesterId : '',
          credits: 4, type: 'Theory', syllabusUrl: ''
        }
      });
    }
  };

  const openEdit = (type, data) => { setModalError(''); setEditing({ type, data: { ...data } }); };

  const setData = (key, value) => setEditing({ ...editing, data: { ...editing.data, [key]: value } });

  const save = async (event) => {
    event.preventDefault();
    const { endpoint } = TYPES[editing.type];
    setBusy(true);
    setModalError('');
    try {
      if (editing.data._id) await api.put(`${endpoint}/${editing.data._id}`, editing.data);
      else await api.post(endpoint, editing.data);
      if (editing.type === 'course' && !editing.data._id) pickCourse(editing.data.courseId);
      if (editing.type === 'semester' && !editing.data._id) {
        setSelCourse(editing.data.courseId || UNASSIGNED);
        setSelSem(editing.data.semesterId);
      }
      setEditing(null);
      reloadAll();
    } catch (err) {
      setModalError(apiMessage(err, `Could not save ${TYPES[editing.type].label.toLowerCase()}`));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    const { endpoint } = TYPES[deleting.type];
    try {
      await api.delete(`${endpoint}/${deleting.data._id}`);
      setDeleting(null);
      reloadAll();
    } catch (err) {
      setDeleting(null);
      setError(apiMessage(err, 'Could not delete record'));
    }
  };

  const deleteMessage = () => {
    if (!deleting) return '';
    const { type, data } = deleting;
    const name = data.name || data[TYPES[type].idKey];
    if (type === 'course') {
      const { semCount, subCount } = courseStats(data.courseId);
      return semCount
        ? `Delete course "${name}"? Its ${semCount} semester(s) and ${subCount} subject(s) will become unassigned.`
        : `Delete course "${name}"?`;
    }
    if (type === 'semester') {
      const n = (tree.subsBySem[data.semesterId] || []).length;
      return n ? `Delete "${name}"? Its ${n} subject(s) will become unassigned.` : `Delete "${name}"?`;
    }
    return `Delete subject "${name}"?`;
  };

  const renderModal = () => {
    if (!editing) return null;
    const { type, data } = editing;
    const isEdit = !!data._id;
    const meta = TYPES[type];
    return (
      <Modal title={`${isEdit ? 'Edit' : 'Add'} ${meta.label.toLowerCase()}`} onClose={() => setEditing(null)}>
        <form onSubmit={save} className="form-grid">
          {modalError && (
            <div className="field full"><Alert type="error" message={modalError} onClose={() => setModalError('')} /></div>
          )}
          {type === 'course' && (
            <>
              <Field label="Course ID" hint="Short code, e.g. CS, ME, MTECH-CS">
                <input required value={data.courseId} disabled={isEdit} onChange={(e) => setData('courseId', e.target.value)} />
              </Field>
              <Field label="Course name">
                <input required value={data.name} onChange={(e) => setData('name', e.target.value)} />
              </Field>
              <Field label="Course type">
                <select value={data.courseType || 'B.Tech'} onChange={(e) => setData('courseType', e.target.value)}>
                  {['B.Tech', 'M.Tech', 'PhD', 'Diploma', 'School', 'Other'].map((t) => <option key={t}>{t}</option>)}
                </select>
              </Field>
              <Field label="Level (school class / program level)" hint="For school use 5, 6, 7…12">
                <input value={data.level || ''} onChange={(e) => setData('level', e.target.value)} placeholder="5" />
              </Field>
            </>
          )}
          {type === 'semester' && (
            <>
              <Field label="Course">
                <select required value={data.courseId || ''} onChange={(e) => setData('courseId', e.target.value)}>
                  <option value="" disabled>Select course</option>
                  {courseList.map((c) => <option key={c.courseId} value={c.courseId}>{c.courseId} — {c.name}</option>)}
                </select>
              </Field>
              <Field label="Semester ID" hint="Unique code, e.g. BT1, ME-S1">
                <input required value={data.semesterId} disabled={isEdit} onChange={(e) => setData('semesterId', e.target.value)} />
              </Field>
              <Field label="Name">
                <input required value={data.name} onChange={(e) => setData('name', e.target.value)} />
              </Field>
              <Field label="Type">
                <select value={data.kind || 'Semester'} onChange={(e) => setData('kind', e.target.value)}>
                  <option value="Semester">Semester (college)</option>
                  <option value="Session">Session / class (school)</option>
                </select>
              </Field>
              {(data.kind || 'Semester') === 'Session' && (
                <>
                  <Field label="Academic session"><input value={data.session || ''} placeholder="2026-27" onChange={(e) => setData('session', e.target.value)} /></Field>
                  <Field label="Section"><input value={data.section || ''} placeholder="A" onChange={(e) => setData('section', e.target.value)} /></Field>
                  <Field label="Class"><input value={data.grade || ''} placeholder="5" onChange={(e) => setData('grade', e.target.value)} /></Field>
                </>
              )}
            </>
          )}
          {type === 'subject' && (
            <>
              <Field label="Semester">
                <select required value={data.semesterId || ''} onChange={(e) => setData('semesterId', e.target.value)}>
                  <option value="" disabled>Select semester</option>
                  {courseList.map((c) => (
                    <optgroup key={c.courseId} label={`${c.courseId} — ${c.name}`}>
                      {(tree.semsByCourse[c.courseId] || []).map((s) => (
                        <option key={s.semesterId} value={s.semesterId}>{s.name} ({s.semesterId})</option>
                      ))}
                    </optgroup>
                  ))}
                  {(tree.semsByCourse[UNASSIGNED] || []).length > 0 && (
                    <optgroup label="Unassigned">
                      {tree.semsByCourse[UNASSIGNED].map((s) => (
                        <option key={s.semesterId} value={s.semesterId}>{s.name} ({s.semesterId})</option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </Field>
              <Field label="Subject code">
                <input required value={data.subjectId} disabled={isEdit} onChange={(e) => setData('subjectId', e.target.value)} />
              </Field>
              <Field label="Subject name">
                <input required value={data.name} onChange={(e) => setData('name', e.target.value)} />
              </Field>
              <Field label="Type">
                <select value={data.type || 'Theory'} onChange={(e) => setData('type', e.target.value)}>
                  {['Theory', 'Lab', 'Elective', 'Project'].map((t) => <option key={t}>{t}</option>)}
                </select>
              </Field>
              <Field label="Credits">
                <input type="number" min="0" max="30" value={data.credits ?? 0} onChange={(e) => setData('credits', e.target.value)} />
              </Field>
              {data.type === 'Elective' && (
                <Field label="Elective group" hint="Students pick one subject per group, e.g. “Open Elective I”">
                  <input value={data.electiveGroup || ''} onChange={(e) => setData('electiveGroup', e.target.value)} />
                </Field>
              )}
              <div className="field full">
                <span>Syllabus link (PDF / Drive)</span>
                <input type="url" placeholder="https://…" value={data.syllabusUrl || ''} onChange={(e) => setData('syllabusUrl', e.target.value)} />
              </div>
            </>
          )}
          <div className="form-actions">
            <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    );
  };

  const activeStats = courseStats(activeCourseId);

  return (
    <>
      <PageHeader
        title="Courses & subjects"
        subtitle={`${courseList.length} courses · ${semesterList.length} semesters · ${subjectList.length} subjects`}
        action={<button className="btn primary" onClick={() => openAdd('course')}>+ Add course</button>}
      />
      <Alert type="error" message={error} onClose={() => setError('')} />

      <div className="cs-layout">
        {/* ---------- Course list ---------- */}
        <aside className="cs-courses">
          <input
            className="cs-search"
            placeholder="Search courses…"
            value={courseQuery}
            onChange={(e) => setCourseQuery(e.target.value)}
          />
          <div className="cs-course-list">
            {shownCourses.map((c) => {
              const { semCount, subCount } = courseStats(c.courseId);
              return (
                <button
                  key={c._id}
                  className={`cs-course ${c.courseId === activeCourseId ? 'active' : ''}`}
                  onClick={() => pickCourse(c.courseId)}
                >
                  <span className="cs-course-code">{c.courseId}</span>
                  <span className="cs-course-body">
                    <strong>{c.name}</strong>
                    <small>{semCount} semesters · {subCount} subjects</small>
                  </span>
                </button>
              );
            })}
            {!shownCourses.length && <p className="cs-muted cs-pad">No courses match.</p>}
            {hasUnassigned && (
              <button
                className={`cs-course unassigned ${activeCourseId === UNASSIGNED ? 'active' : ''}`}
                onClick={() => pickCourse(UNASSIGNED)}
              >
                <span className="cs-course-code">?</span>
                <span className="cs-course-body">
                  <strong>Unassigned</strong>
                  <small>Items not linked to any course</small>
                </span>
              </button>
            )}
          </div>
        </aside>

        {/* ---------- Course detail ---------- */}
        <section className="cs-detail">
          {!activeCourseId ? (
            <div className="cs-empty">
              <strong>No courses yet</strong>
              <p>Add your first course, then add its semesters and subjects.</p>
              <button className="btn primary" onClick={() => openAdd('course')}>+ Add course</button>
            </div>
          ) : (
            <>
              <header className="cs-detail-head">
                <div>
                  <div className="cs-title-row">
                    {activeCourse && <span className="cs-course-code lg">{activeCourse.courseId}</span>}
                    <h2>{activeCourse ? activeCourse.name : 'Unassigned items'}</h2>
                  </div>
                  <p>{activeStats.semCount} semesters · {activeStats.subCount} subjects</p>
                </div>
                {activeCourse && (
                  <div className="row-actions">
                    <button className="btn small ghost" onClick={() => openEdit('course', activeCourse)}>Edit course</button>
                    <button className="btn small danger-ghost" onClick={() => setDeleting({ type: 'course', data: activeCourse })}>Delete</button>
                  </div>
                )}
              </header>

              <div className="cs-sem-bar">
                <div className="cs-sem-chips">
                  {semChips.map((s) => {
                    const n = (tree.subsBySem[s.semesterId] || []).length;
                    return (
                      <button
                        key={s.semesterId}
                        className={`cs-chip ${activeSem?.semesterId === s.semesterId ? 'active' : ''}`}
                        onClick={() => { setSelSem(s.semesterId); setSubjectQuery(''); }}
                        title={s.virtual ? 'Subjects whose semester no longer exists' : s.semesterId}
                      >
                        {s.name}
                        <em>{n}</em>
                      </button>
                    );
                  })}
                  {!semChips.length && <span className="cs-muted">No semesters in this course yet.</span>}
                </div>
                {activeCourse && (
                  <button className="btn small primary" onClick={() => openAdd('semester')}>+ Semester</button>
                )}
              </div>

              {activeSem && (
                <div className="cs-subjects">
                  <div className="cs-subjects-head">
                    <div>
                      <h3>{activeSem.name}</h3>
                      {!activeSem.virtual && <small>ID {activeSem.semesterId} · {semSubjects.length} subjects</small>}
                    </div>
                    <div className="cs-subjects-tools">
                      {semSubjects.length > 5 && (
                        <input
                          className="cs-search sm"
                          placeholder="Search subjects…"
                          value={subjectQuery}
                          onChange={(e) => setSubjectQuery(e.target.value)}
                        />
                      )}
                      {!activeSem.virtual && (
                        <>
                          <button className="btn small ghost" onClick={() => openEdit('semester', activeSem)}>Edit semester</button>
                          <button className="btn small danger-ghost" onClick={() => setDeleting({ type: 'semester', data: activeSem })}>Delete</button>
                          <button className="btn small primary" onClick={() => openAdd('subject')}>+ Subject</button>
                        </>
                      )}
                    </div>
                  </div>

                  {shownSubjects.length ? (
                    <ul className="cs-subject-list">
                      {shownSubjects.map((s) => (
                        <li key={s._id}>
                          <span className="cs-subject-code">{s.subjectId}</span>
                          <span className="cs-subject-name">
                            {s.name}
                            <small className="cs-subject-meta">
                              {s.type || 'Theory'} · {s.credits || 0} credits{s.syllabusUrl ? ' · syllabus ✓' : ''}
                            </small>
                          </span>
                          <span className="row-actions">
                            <button className="btn small ghost" onClick={() => openEdit('subject', s)}>Edit</button>
                            <button className="btn small danger-ghost" onClick={() => setDeleting({ type: 'subject', data: s })}>Delete</button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="cs-empty sm">
                      <p>{q ? 'No subjects match your search.' : 'No subjects in this semester yet.'}</p>
                      {!q && !activeSem.virtual && (
                        <button className="btn small primary" onClick={() => openAdd('subject')}>+ Add subject</button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {renderModal()}
      {deleting && (
        <ConfirmDialog message={deleteMessage()} onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}
