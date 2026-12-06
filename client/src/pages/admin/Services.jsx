import { useEffect, useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Card, ErrorBox, Loading, PageHeader } from '../../components/UI';

const SERVICES = [
  { key: 'library', label: 'Library', description: 'Book catalogue, issued books and returns' },
  { key: 'placements', label: 'Placements', description: 'Eligible drives, applications and status' },
  { key: 'projects', label: 'Projects', description: 'Teams, guides, milestones and feedback' },
  { key: 'certificates', label: 'Certificates', description: 'Certificate requests and downloads' },
  { key: 'hostel', label: 'Hostel', description: 'Hostel allocation and complaints' },
  { key: 'transport', label: 'Transport', description: 'Bus routes and passes' }
];

export default function AdminServices() {
  const settings = useFetch('/api/admit/settings');
  const [services, setServices] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (settings.data?.services) setServices({ ...settings.data.services });
    else if (settings.data) setServices({ library: true, placements: false, projects: false, certificates: true, hostel: false, transport: false });
  }, [settings.data]);

  if (settings.loading || !services) return <Loading />;
  if (settings.error) return <ErrorBox message={settings.error} onRetry={settings.reload} />;

  const save = async () => {
    setBusy(true); setError('');
    try {
      await api.put('/api/admit/settings', { services });
      setMessage('Service settings saved');
      settings.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save settings')); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Student Services" subtitle="Enable or disable services in the student portal"
        action={<button className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>} />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <Card>
        <div className="card-title"><h2>Enabled services</h2><span>Disabled services show no link to students</span></div>
        <div className="service-toggles">
          {SERVICES.map((s) => (
            <label key={s.key} className="service-toggle">
              <span>
                <strong>{s.label}</strong>
                <small>{s.description}</small>
              </span>
              <input
                type="checkbox"
                checked={services[s.key] !== false}
                onChange={(e) => setServices({ ...services, [s.key]: e.target.checked })}
              />
            </label>
          ))}
        </div>
      </Card>
    </>
  );
}
