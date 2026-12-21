import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, ConfirmDialog, DataTable, ErrorBox, Field, Loading, PageHeader
} from '../../components/UI';
import ConflictPreview from '../../components/ConflictPreview';
import TimetableChangeForm from '../../components/TimetableChangeForm';
import TimetableChangePanel from '../../components/TimetableChangePanel';

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const TIMES = ['09:00 AM', '10:00 AM', '11:00 AM', '12:00 PM', '02:00 PM', '03:00 PM', '04:00 PM'];
const EMPTY_FORM = {
  semesterId: '', day: 'MONDAY', time: '09:00 AM', startTime: '', endTime: '',
  roomno: '', courseId: '', subjectId: '', facultyId: '', section: '', labGroup: '', batch: '',
  classType: 'Lecture', remark: ''
};
const STATUS_TONE = { Pending: 'primary', Approved: 'success', Rejected: 'danger', Published: 'success' };

// Admin-entered slots are always unpublished drafts. Approved-unpublished rows
// wait for the HOD to publish; published rows are live and locked.
const isPublishedRow = (row) => row.status === 'Approved' && Boolean(row.publishedAt);
const statusLabel = (row) => (isPublishedRow(row) ? 'Published' : row.status);

export default function AdminTimetable() {
  const timetable = useFetch('/api/timetable');
  const courses = useFetch('/api/courses');
  const semesters = useFetch('/api/semesters');
  const subjects = useFetch('/api/subjects');
  const faculty = useFetch('/api/faculty');
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [requesting, setRequesting] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (timetable.loading) return <Loading />;
  if (timetable.error) return <ErrorBox message={timetable.error} onRetry={timetable.reload} />;

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
  };

  const startEdit = (row) => {
    setError('');
    setEditingId(row._id);
    setForm({
      semesterId: row.semesterId || '',
      day: row.day || 'MONDAY',
      time: row.time || '09:00 AM',
      startTime: row.startTime || '',
      endTime: row.endTime || '',
      roomno: row.roomno || '',
      courseId: row.courseId || '',
      subjectId: row.subjectId || '',
      facultyId: row.facultyId || '',
      section: row.section || '',
      labGroup: row.labGroup || '',
      batch: row.batch || '',
      classType: row.classType || 'Lecture',
      remark: row.remark || ''
    });
  };

  const saveDraft = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = { ...form };
      if (payload.startTime && payload.endTime) payload.time = `${payload.startTime} - ${payload.endTime}`;
      if (!payload.courseId) {
        payload.courseId = (semesters.data || []).find((s) => s.semesterId === payload.semesterId)?.courseId || '';
      }
      if (editingId) {
        await api.put(`/api/admin/academic/timetable/draft/${editingId}`, payload);
      } else {
        await api.post('/api/admin/academic/timetable/draft', payload);
      }
      resetForm();
      timetable.reload();
    } catch (err) {
      setError(apiMessage(err, editingId ? 'Could not update draft' : 'Could not save draft'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/timetable/${deleting._id}`);
      setDeleting(null);
      timetable.reload();
    } catch (err) {
      setDeleting(null);
      setError(apiMessage(err, 'Could not delete slot'));
    }
  };

  const columns = [
    { key: 'day', label: 'Day' },
    { key: 'time', label: 'Time' },
    { key: 'subjectId', label: 'Subject' },
    { key: 'semesterId', label: 'Semester' },
    { key: 'roomno', label: 'Room' },
    { key: 'section', label: 'Section' },
    { key: 'labGroup', label: 'Lab group' },
    { key: 'courseId', label: 'Course' },
    {
      key: 'conflicts', label: 'Conflicts', render: (row) => (
        row.conflictCount
          ? <Badge tone="warning">{row.conflictCount} conflict(s)</Badge>
          : <Badge tone="success">None</Badge>
      )
    },
    {
      key: 'status', label: 'Status', render: (row) => (
        <Badge tone={STATUS_TONE[statusLabel(row)] || 'neutral'}>{statusLabel(row)}</Badge>
      )
    },
    { key: 'remark', label: 'Remark', render: (row) => row.remark || '—' },
    {
      key: 'actions', label: '', render: (row) => (isPublishedRow(row)
        ? (
          <div className="row-actions">
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => setRequesting(row)}>
              Request change
            </button>
            <small className="muted">Published · locked</small>
          </div>
        )
        : (
          <div className="row-actions">
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => startEdit(row)}>Edit draft</button>
            <button type="button" className="btn small danger-ghost" disabled={busy} onClick={() => setDeleting(row)}>Delete</button>
          </div>
        ))
    }
  ];

  return (
    <>
      <PageHeader title="Time table" subtitle="Create drafts, resubmit corrections and track HOD review" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <form className="slot-form" onSubmit={saveDraft}>
        <Field label="Semester">
          <select required value={form.semesterId} onChange={(e) => setForm({ ...form, semesterId: e.target.value })}>
            <option value="">Select semester</option>
            {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Day">
          <select value={form.day} onChange={(e) => setForm({ ...form, day: e.target.value })}>
            {DAYS.map((day) => <option key={day}>{day}</option>)}
          </select>
        </Field>
        <Field label="Time">
          <select value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })}>
            {TIMES.map((time) => <option key={time}>{time}</option>)}
          </select>
        </Field>
        <Field label="Start time"><input value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} placeholder="10:00 AM" /></Field>
        <Field label="End time"><input value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} placeholder="11:00 AM" /></Field>
        <Field label="Room"><input value={form.roomno} onChange={(e) => setForm({ ...form, roomno: e.target.value })} placeholder="204" /></Field>
        <Field label="Section"><input value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })} placeholder="A (blank = all)" /></Field>
        <Field label="Lab group"><input value={form.labGroup} onChange={(e) => setForm({ ...form, labGroup: e.target.value })} placeholder="A2 (blank = all)" /></Field>
        <Field label="Course">
          <select value={form.courseId} onChange={(e) => setForm({ ...form, courseId: e.target.value })}>
            <option value="">Select course</option>
            {(courses.data || []).map((c) => <option key={c._id} value={c.courseId}>{c.courseId}</option>)}
          </select>
        </Field>
        <Field label="Subject">
          <select required value={form.subjectId} onChange={(e) => setForm({ ...form, subjectId: e.target.value })}>
            <option value="">Select subject</option>
            {(subjects.data || []).map((s) => <option key={s._id} value={s.subjectId}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Faculty">
          <select value={form.facultyId} onChange={(e) => setForm({ ...form, facultyId: e.target.value })}>
            <option value="">Select faculty</option>
            {(faculty.data || []).map((f) => <option key={f.facultyId} value={f.facultyId}>{f.name || f.facultyId}</option>)}
          </select>
        </Field>
        <Field label="Remark"><input value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} placeholder="Optional note" /></Field>
        <ConflictPreview form={form} excludeId={editingId} stage="draft" />
        <button className="btn primary" disabled={busy}>
          {busy ? 'Saving…' : editingId ? 'Save draft / resubmit' : '+ Save draft'}
        </button>
        {editingId && (
          <button type="button" className="btn ghost" disabled={busy} onClick={resetForm}>Cancel edit</button>
        )}
      </form>
      <DataTable columns={columns} rows={timetable.data} empty="No timetable slots yet" />
      <TimetableChangePanel
        role="admin"
        endpoint="/api/admin/timetable-change-requests"
        faculty={faculty.data || []}
        onChanged={() => timetable.reload()}
        title="Timetable change requests"
        subtitle="Read-only college view; changes require HOD approval"
      />
      {requesting && (
        <TimetableChangeForm
          slot={requesting}
          faculty={faculty.data || []}
          onClose={() => setRequesting(null)}
          onSaved={(_doc, draft) => {
            setMessage(draft
              ? 'Draft change request saved.'
              : 'Change request submitted. The department HOD must approve it before it takes effect.');
            timetable.reload();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog message="Delete this unpublished timetable draft?" onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />
      )}
    </>
  );
}
