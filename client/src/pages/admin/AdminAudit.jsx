import useFetch from '../../api/useFetch';
import { DataTable, ErrorBox, Loading, PageHeader } from '../../components/UI';

export default function AdminAudit() {
  const { data, loading, error, reload } = useFetch('/api/admin/audit?limit=200');
  if (loading) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;

  return (
    <>
      <PageHeader title="Audit trail" subtitle="Who authorised the decision and who entered it into the system" />
      <DataTable
        columns={[
          { key: 'at', label: 'When', render: (r) => new Date(r.at || r.createdAt).toLocaleString() },
          { key: 'action', label: 'Action' },
          { key: 'entityType', label: 'Record' },
          { key: 'entityId', label: 'Reference', render: (r) => <span className="mono">{r.entityId}</span> },
          { key: 'decisionAuthority', label: 'Decision authority' },
          { key: 'enteredBy', label: 'Entered by' },
          { key: 'fromStatus', label: 'From' },
          { key: 'toStatus', label: 'To' },
          { key: 'comment', label: 'Note' }
        ]}
        rows={data || []}
        empty="No administrative actions recorded yet"
      />
    </>
  );
}
