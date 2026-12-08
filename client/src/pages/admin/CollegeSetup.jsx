import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, DataTable, ErrorBox, Field, Loading, PageHeader, StatCard } from '../../components/UI';

const PANELS = [
  { key: 'profile', label: 'College profile' },
  { key: 'overview', label: 'Overview' },
  { key: 'schools', label: 'Schools' },
  { key: 'departments', label: 'Departments' },
  { key: 'programmes', label: 'Programmes / Syllabus' },
  { key: 'batches', label: 'Batches' },
  { key: 'sections', label: 'Sections' },
  { key: 'labGroups', label: 'Lab groups' },
  { key: 'rooms', label: 'Rooms & labs' },
  { key: 'subjects', label: 'Subject catalogue' },
  { key: 'snapshot', label: 'Historical snapshot' }
];

const FIELDS = {
  schools: [
    { key: 'schoolId', label: 'School ID' }, { key: 'name', label: 'Name' },
    { key: 'code', label: 'Code' }, { key: 'currentTerm', label: 'Current term' }
  ],
  departments: [
    { key: 'courseId', label: 'Department / course ID' }, { key: 'name', label: 'Name' },
    { key: 'schoolId', label: 'School ID' }, { key: 'courseType', label: 'Programme type' }
  ],
  programmes: [
    { key: 'code', label: 'Programme code' }, { key: 'name', label: 'Name' },
    { key: 'departmentId', label: 'Department' }, { key: 'syllabusVersion', label: 'Syllabus version' },
    { key: 'effectiveTerm', label: 'Approved effective term' }, { key: 'approvedBy', label: 'Approved by' },
    { key: 'previousVersionId', label: 'Previous version ID (optional)' }
  ],
  batches: [
    { key: 'batchId', label: 'Batch ID (2025-29)' }, { key: 'startYear', label: 'Start year' },
    { key: 'endYear', label: 'End year' }, { key: 'departmentId', label: 'Department' },
    { key: 'programmeApprovalId', label: 'Programme approval ID' },
    { key: 'sections', label: 'Sections (comma separated)' }, { key: 'labGroups', label: 'Lab groups (comma separated)' }
  ],
  sections: [
    { key: 'code', label: 'Section code' }, { key: 'name', label: 'Name' },
    { key: 'batchId', label: 'Batch ID' }, { key: 'departmentId', label: 'Department' }
  ],
  labGroups: [
    { key: 'code', label: 'Lab group code' }, { key: 'name', label: 'Name' },
    { key: 'batchId', label: 'Batch ID' }, { key: 'departmentId', label: 'Department' }
  ],
  rooms: [
    { key: 'roomNo', label: 'Room no' }, { key: 'name', label: 'Name' },
    { key: 'type', label: 'Type', options: ['Classroom', 'Lab', 'Seminar Hall'] },
    { key: 'building', label: 'Building' }, { key: 'floor', label: 'Floor' }, { key: 'capacity', label: 'Capacity' }
  ],
  subjects: [
    { key: 'subjectId', label: 'Subject code (new version = new code)' }, { key: 'name', label: 'Name' },
    { key: 'credits', label: 'Credits' }, { key: 'type', label: 'Type', options: ['Theory', 'Lab', 'Elective', 'Project'] },
    { key: 'semesterId', label: 'Semester' }, { key: 'syllabusVersion', label: 'Syllabus version' },
    { key: 'effectiveTerm', label: 'Approved effective term' }, { key: 'approvedBy', label: 'Approved by' },
    { key: 'programmeApprovalId', label: 'Programme approval ID' }, { key: 'batchId', label: 'Batch ID' },
    { key: 'previousVersionId', label: 'Previous version ID (optional)' }
  ]
};

const emptyForm = (type) => Object.fromEntries(FIELDS[type].map((field) => [field.key, field.options ? field.options[0] : '']));

function SetupPanel({ type, refreshKey }) {
  const { data, loading, error, reload } = useFetch(`/api/admin/setup/${type}`);
  const [form, setForm] = useState(emptyForm(type));
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true); setIssue(''); setMessage('');
    try {
      const body = { ...form };
      if (type === 'batches' || type === 'sections' || type === 'labGroups') {
        if (typeof body.sections === 'string') body.sections = body.sections.split(',').map((s) => s.trim()).filter(Boolean);
        if (typeof body.labGroups === 'string') body.labGroups = body.labGroups.split(',').map((s) => s.trim()).filter(Boolean);
      }
      if (body.credits !== undefined) body.credits = Number(body.credits) || 0;
      await api.post(`/api/admin/setup/${type}`, body);
      setForm(emptyForm(type));
      setMessage(`${type} record created`);
      reload();
    } catch (err) { setIssue(apiMessage(err, 'Could not create record')); }
    finally { setBusy(false); }
  };

  const run = async (method, path, ok) => {
    setBusy(true); setIssue(''); setMessage('');
    try { await api.request({ method, url: path, data: { authority: 'College Admin' } }); setMessage(ok); reload(); }
    catch (err) { setIssue(apiMessage(err, 'Action failed')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />
      <Card className="form-card" style={{ marginBottom: 16 }}>
        <div className="card-title"><h2>Add {type}</h2><span>Approved by College Admin · recorded with effective term</span></div>
        <form className="form-grid" onSubmit={submit}>
          {FIELDS[type].map((field) => (
            <Field key={field.key} label={field.label}>
              {field.options ? (
                <select value={form[field.key]} onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}>
                  {field.options.map((option) => <option key={option}>{option}</option>)}
                </select>
              ) : (
                <input value={form[field.key]} onChange={(e) => setForm({ ...form, [field.key]: e.target.value })} />
              )}
            </Field>
          ))}
          <div className="form-actions"><button className="btn primary" disabled={busy}>Create</button></div>
        </form>
      </Card>
      <DataTable
        columns={[
          { key: 'code', label: 'Code', render: (r) => <span className="mono">{r.schoolId || r.courseId || r.code || r.batchId || r.roomNo || r.subjectId || r._id}</span> },
          { key: 'name', label: 'Name / detail', render: (r) => r.name || r.degreeType || r.type || '' },
          { key: 'syllabusVersion', label: 'Syllabus version', render: (r) => r.syllabusVersion || '—' },
          { key: 'effectiveTerm', label: 'Effective term', render: (r) => r.effectiveTerm || '—' },
          { key: 'status', label: 'Status', render: (r) => <span className={`badge ${r.status === 'Archived' ? 'neutral' : 'success'}`}>{r.status || 'Active'}</span> },
          { key: 'usageCount', label: 'In use', render: (r) => r.usageCount ?? '—' },
          {
            key: 'actions', label: 'Actions', render: (r) => (
              <div className="row-actions">
                <button className="btn small ghost" disabled={busy || r.status === 'Archived'}
                  onClick={() => run('put', `/api/admin/setup/${type}/${r._id}/archive`, 'Archived — historical records preserved')}>Archive</button>
                {!r.usageCount && (
                  <button className="btn small danger-ghost" disabled={busy}
                    onClick={() => run('delete', `/api/admin/setup/${type}/${r._id}`, 'Unused record deleted')}>Delete</button>
                )}
              </div>
            )
          }
        ]}
        rows={data || []}
        empty={`No ${type} records yet`}
      />
    </>
  );
}

function SnapshotPanel({ batches }) {
  const [batchId, setBatchId] = useState('');
  const snapshot = useFetch(batchId ? `/api/admin/setup/snapshot?batchId=${encodeURIComponent(batchId)}` : '', !!batchId);
  return (
    <>
      <Card className="form-card">
        <div className="card-title"><h2>Historical setup snapshot</h2><span>Shows the syllabus/enrolment that old marksheets and attendance use</span></div>
        <Field label="Batch">
          <select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
            <option value="">Select batch</option>
            {(batches.data || []).map((b) => <option key={b._id} value={b.batchId}>{b.batchId}</option>)}
          </select>
        </Field>
      </Card>
      {batchId && (snapshot.loading ? <Loading /> : snapshot.error ? <ErrorBox message={snapshot.error} onRetry={snapshot.reload} /> : (
        <Card>
          <div className="card-title"><h2>{snapshot.data.batch?.batchId}</h2><span>{snapshot.data.effectiveTerm} · syllabus {snapshot.data.syllabusVersion || '—'}</span></div>
          <p className="muted-sm">Approved programme: {snapshot.data.approval?.name || '—'} ({snapshot.data.approval?.code || '—'})</p>
          <DataTable columns={[
            { key: 'subjectId', label: 'Subject' }, { key: 'name', label: 'Name' },
            { key: 'credits', label: 'Credits' }, { key: 'type', label: 'Type' },
            { key: 'syllabusVersion', label: 'Syllabus version' }
          ]} rows={snapshot.data.subjects || []} empty="No subjects linked to this approval" />
          <p className="muted-sm">
            Linked records: {snapshot.data.records?.markSheets || 0} marksheets · {snapshot.data.records?.attendance || 0} attendance entries · {snapshot.data.records?.results || 0} published results
          </p>
        </Card>
      ))}
    </>
  );
}

export default function CollegeSetup() {
  const [tab, setTab] = useState('profile');
  const overview = useFetch('/api/admin/setup/overview');
  const college = useFetch('/api/admin/setup/college');
  const batches = useFetch('/api/admin/setup/batches');
  const [profile, setProfile] = useState(null);
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState('');

  if (overview.loading || college.loading) return <Loading />;
  if (overview.error) return <ErrorBox message={overview.error} onRetry={overview.reload} />;

  const saveProfile = async (event) => {
    event.preventDefault(); setIssue(''); setMessage('');
    try { await api.put('/api/admin/setup/college', profile); setMessage('College profile saved'); college.reload(); }
    catch (err) { setIssue(apiMessage(err, 'Could not save profile')); }
  };

  const form = profile || college.data || {};
  const counts = overview.data?.counts || {};

  return (
    <>
      <PageHeader title="College & academic setup" subtitle={`${form.name || 'College'} · scope ${overview.data?.collegeId || 'MAIN'}`} />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={issue} onClose={() => setIssue('')} />

      <div className="action-tabs">
        {PANELS.map((panel) => <button key={panel.key} className={`pt-chip ${tab === panel.key ? 'active' : ''}`} onClick={() => setTab(panel.key)}>{panel.label}</button>)}
      </div>

      {tab === 'profile' && (
        <Card className="form-card">
          <div className="card-title"><h2>College profile</h2><span>Identity used on notices and documents</span></div>
          <form className="form-grid" onSubmit={saveProfile}>
            {['name', 'code', 'affiliation', 'address', 'phone', 'email', 'website'].map((key) => (
              <Field key={key} label={key.replace(/([A-Z])/g, ' $1')}>
                <input value={form[key] || ''} onChange={(e) => setProfile({ ...form, [key]: e.target.value })} />
              </Field>
            ))}
            <div className="form-actions"><button className="btn primary">Save profile</button></div>
          </form>
        </Card>
      )}

      {tab === 'overview' && (
        <>
          <div className="stat-grid">
            {Object.entries(counts).map(([key, value]) => <StatCard key={key} label={key.replace(/([A-Z])/g, ' $1')} value={value} />)}
          </div>
          <Card><div className="card-title"><h2>Setup path</h2><span>Example structure</span></div><p>{overview.data?.pathExample}</p></Card>
        </>
      )}

      {tab === 'snapshot' && <SnapshotPanel batches={batches} />}

      {['schools', 'departments', 'programmes', 'batches', 'sections', 'labGroups', 'rooms', 'subjects'].includes(tab) && (
        <SetupPanel type={tab} refreshKey={tab} />
      )}
    </>
  );
}
