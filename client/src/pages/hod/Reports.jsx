import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { apiMessage, downloadFile } from '../../api/http';
import { Alert, Card, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';
import { useAuth } from '../../context/AuthContext';

const REPORTS = [
  { key: 'workload', label: 'Faculty workload', desc: 'Classes and subjects per teacher' },
  { key: 'unassigned', label: 'Unassigned subjects', desc: 'Subjects without an approved teacher' },
  { key: 'attendance', label: 'Pending attendance', desc: 'Register status for the selected date' },
  { key: 'marks', label: 'Marksheet status', desc: 'Submitted, missing, blank, zero and absent' },
  { key: 'results', label: 'Published internal results', desc: 'Single published version only' }
];

export default function HodReports() {
  const { user } = useAuth();
  const [semesterId, setSemesterId] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [exportError, setExportError] = useState('');
  const permissions = useFetch('/api/hod/permissions');
  const semesters = useFetch('/api/semesters');

  if (permissions.loading || semesters.loading) return <Loading />;
  if (permissions.error) return <ErrorBox message={permissions.error} />;

  const canExport = permissions.data?.export !== false;
  const query = new URLSearchParams({
    ...(semesterId ? { semesterId } : {}),
    ...(date ? { date } : {})
  }).toString();
  // Exports go through the authenticated client: a plain link cannot send the
  // Bearer token and would always answer 401.
  const exportReport = (type) => {
    setExportError('');
    downloadFile(`/api/hod/reports/export?type=${type}&${query}`, `hod-${type}.csv`)
      .catch((err) => setExportError(apiMessage(err, 'Export failed')));
  };

  return (
    <>
      <PageHeader title="Department reports" subtitle={`${user.departmentId} · exports respect your permissions`} />
      <Alert type="error" message={exportError} onClose={() => setExportError('')} />
      <div className="stat-grid four">
        <StatCard label="View" value={permissions.data?.view === false ? 'Denied' : 'Allowed'} tone="primary" />
        <StatCard label="Assign" value={permissions.data?.assign === false ? 'Denied' : 'Allowed'} tone="violet" />
        <StatCard label="Approve" value={permissions.data?.approve === false ? 'Denied' : 'Allowed'} tone="teal" />
        <StatCard label="Publish" value={permissions.data?.publish ? 'Allowed' : 'Denied'} tone="amber" />
      </div>

      <Card className="form-card" style={{ marginBottom: 16 }}>
        <div className="form-grid two">
          <label className="field"><span>Semester</span>
            <select value={semesterId} onChange={(e) => setSemesterId(e.target.value)}>
              <option value="">All semesters</option>
              {(semesters.data || []).map((s) => <option key={s._id} value={s.semesterId}>{s.name}</option>)}
            </select>
          </label>
          <label className="field"><span>Attendance date</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
      </Card>

      <div className="assignment-list">
        {REPORTS.map((report) => (
          <Card key={report.key} className="assignment-card">
            <div className="assignment-top">
              <div><h3>{report.label}</h3><small>{report.desc}</small></div>
              {canExport ? (
                <button type="button" className="btn small primary" onClick={() => exportReport(report.key)}>Export CSV</button>
              ) : <span className="badge warning">Export not permitted</span>}
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
