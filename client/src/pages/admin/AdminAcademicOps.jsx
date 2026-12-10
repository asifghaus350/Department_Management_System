import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, PageHeader, StatCard } from '../../components/UI';

export default function AdminAcademicOps() {
  const [tab, setTab] = useState('classes');
  const classes = useFetch('/api/admin/academic/class-list');
  const rooms = useFetch('/api/admin/academic/rooms');
  const subjects = useFetch('/api/admin/academic/subjects');
  const allocations = useFetch('/api/admin/academic/allocations');
  const shared = useFetch('/api/admin/academic/shared-requests');
  const [classForm, setClassForm] = useState({ semesterId: '', section: '', labGroup: '', courseId: '' });
  const [roomForm, setRoomForm] = useState({ roomNo: '', name: '', type: 'Classroom', building: '', capacity: '' });
  const [allocation, setAllocation] = useState({ facultyId: '', subjectId: '', semesterId: '', section: '', labGroup: '', batch: '', approvedBy: '', authorityRef: '' });
  const [slot, setSlot] = useState({ semesterId: '', courseId: '', subjectId: '', day: 'MONDAY', time: '10:00 AM - 11:00 AM', roomno: '', section: '', labGroup: '', classType: 'Lecture' });
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  if (classes.loading || rooms.loading || subjects.loading) return <Loading />;
  if (classes.error) return <ErrorBox message={classes.error} onRetry={classes.reload} />;

  const run = async (method, url, body, ok) => {
    setBusy(true); setMessage(''); setIssue('');
    try {
      const { data } = await api.request({ method, url, data: body });
      setMessage(ok || data.message || 'Saved');
      classes.reload(); rooms.reload(); subjects.reload(); allocations.reload();
      return data;
    } catch (err) { setIssue(apiMessage(err, 'Action failed')); return null; }
    finally { setBusy(false); }
  };

  const reloadClasses = async () => {
    const query = new URLSearchParams(Object.entries(classForm).filter(([, v]) => v));
    const { data } = await api.get(`/api/admin/academic/class-list?${query}`);
    setMessage(`${data.count} student(s) in this class list`);
  };

  return (
    <>
      <PageHeader title="Academic operations" subtitle="Class lists, rooms, approved subjects, HOD decisions and clash-checked timetable drafts" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

      <div className="action-tabs">
        {[['classes', 'Class lists'], ['rooms', 'Rooms & labs'], ['subjects', 'Approved subjects'], ['allocations', 'Allocations'], ['timetable', 'Timetable drafts'], ['shared', 'Shared requests']].map(([key, label]) => (
          <button key={key} className={`pt-chip ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>

      {tab === 'classes' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Class list</h2><span>Students enrolled in a semester / section / lab group</span></div>
            <div className="form-grid">
              {Object.keys(classForm).map((key) => (
                <Field key={key} label={key.replace(/Id/g, ' ID')}>
                  <input value={classForm[key]} onChange={(e) => setClassForm({ ...classForm, [key]: e.target.value })} />
                </Field>
              ))}
              <div className="form-actions"><button className="btn primary" disabled={busy} onClick={reloadClasses}>Build list</button></div>
            </div>
          </Card>
          <div className="stat-grid three">
            <StatCard label="Students" value={classes.data?.count || 0} />
            <StatCard label="Sections" value={Object.keys(classes.data?.grouped?.bySection || {}).length} />
            <StatCard label="Lab groups" value={Object.keys(classes.data?.grouped?.byLabGroup || {}).length} />
          </div>
          <DataTable columns={[
            { key: 'rollno', label: 'Roll no' }, { key: 'name', label: 'Name' }, { key: 'courseId', label: 'Programme' },
            { key: 'semesterId', label: 'Semester' }, { key: 'section', label: 'Section' }, { key: 'labGroup', label: 'Lab' }
          ]} rows={classes.data?.students || []} empty="No students for these filters" />
        </>
      )}

      {tab === 'rooms' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Maintain room / lab</h2><span>Used by the timetable clash check</span></div>
            <div className="form-grid">
              {Object.keys(roomForm).map((key) => (
                <Field key={key} label={key}>
                  <input value={roomForm[key]} onChange={(e) => setRoomForm({ ...roomForm, [key]: e.target.value })} />
                </Field>
              ))}
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', '/api/admin/academic/rooms', roomForm, 'Room saved')}>Save room</button></div>
            </div>
          </Card>
          <DataTable columns={[
            { key: 'roomNo', label: 'Room' }, { key: 'name', label: 'Name' }, { key: 'type', label: 'Type' },
            { key: 'building', label: 'Building' }, { key: 'capacity', label: 'Capacity' }, { key: 'status', label: 'Status' }
          ]} rows={rooms.data || []} empty="No rooms yet" />
        </>
      )}

      {tab === 'subjects' && (
        <DataTable columns={[
          { key: 'subjectId', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'credits', label: 'Credits' },
          { key: 'type', label: 'Type' }, { key: 'syllabusVersion', label: 'Syllabus' },
          { key: 'effectiveTerm', label: 'Effective term' }, { key: 'approvedBy', label: 'Approved by' }
        ]} rows={subjects.data || []} empty="No approved subjects yet" />
      )}

      {tab === 'allocations' && (
        <>
          <Card className="form-card">
            <div className="card-title"><h2>Enter an approved allocation</h2><span>Approved by (authority) and Entered by (login) are both stored</span></div>
            <div className="form-grid">
              {Object.keys(allocation).map((key) => (
                <Field key={key} label={key.replace(/Id/g, ' ID')}>
                  <input value={allocation[key]} onChange={(e) => setAllocation({ ...allocation, [key]: e.target.value })} />
                </Field>
              ))}
              <div className="form-actions"><button className="btn primary" disabled={busy}
                onClick={() => run('post', '/api/admin/academic/allocations', allocation, 'Approved allocation recorded')}>Record allocation</button></div>
            </div>
          </Card>
          <DataTable columns={[
            { key: 'facultyId', label: 'Faculty' }, { key: 'subjectId', label: 'Subject' }, { key: 'semesterId', label: 'Semester' },
            { key: 'section', label: 'Section' }, { key: 'labGroup', label: 'Lab' },
            { key: 'approvedBy', label: 'Approved by' }, { key: 'enteredBy', label: 'Entered by' },
            { key: 'authorityRef', label: 'Authority ref' }, { key: 'status', label: 'Status' }
          ]} rows={allocations.data || []} empty="No approved allocations yet" />
        </>
      )}

      {tab === 'timetable' && (
        <Card className="form-card">
          <div className="card-title"><h2>Timetable draft</h2><span>Overlapping teacher, room or section is refused before saving</span></div>
          <div className="form-grid">
            {Object.keys(slot).map((key) => (
              <Field key={key} label={key.replace(/Id/g, ' ID')}>
                <input value={slot[key]} onChange={(e) => setSlot({ ...slot, [key]: e.target.value })} />
              </Field>
            ))}
            <div className="form-actions"><button className="btn primary" disabled={busy}
              onClick={() => run('post', '/api/admin/academic/timetable/draft', slot, 'Draft saved — HOD can now publish')}>Save draft</button></div>
          </div>
        </Card>
      )}

      {tab === 'shared' && (
        <Card>
          <div className="card-title"><h2>Shared faculty / lab requests</h2><span>{shared.data?.note}</span></div>
          <h3 className="pt-section-title">Faculty</h3>
          <DataTable columns={[
            { key: 'requestId', label: 'Reference' }, { key: 'fromDepartment', label: 'From' }, { key: 'toDepartment', label: 'To' },
            { key: 'subjectId', label: 'Subject' }, { key: 'status', label: 'Status' }, { key: 'pendingWith', label: 'Pending with' }
          ]} rows={shared.data?.faculty || []} empty="No shared faculty requests" />
          <h3 className="pt-section-title">Lab bookings</h3>
          <DataTable columns={[
            { key: 'labName', label: 'Lab' }, { key: 'departmentId', label: 'Department' }, { key: 'day', label: 'Day' },
            { key: 'startTime', label: 'From' }, { key: 'endTime', label: 'To' }, { key: 'status', label: 'Status' }
          ]} rows={shared.data?.labs || []} empty="No lab bookings" />
        </Card>
      )}
    </>
  );
}
