import { useState } from 'react';
import useFetch from '../../api/useFetch';
import TimetableGrid from '../../components/TimetableGrid';
import EffectiveSessions from '../../components/EffectiveSessions';
import TimetablePdfButton from '../../components/TimetablePdfButton';
import TimetableChangeForm from '../../components/TimetableChangeForm';
import TimetableChangePanel from '../../components/TimetableChangePanel';
import { Alert, ErrorBox, Loading, PageHeader } from '../../components/UI';

export default function FacultyTimetable() {
  const weekly = useFetch('/api/timetable/faculty', {
    events: ['timetable.published', 'timetable.updated', 'timetable.cancelled'],
    refetchOnFocus: true
  });
  const effective = useFetch('/api/timetable/faculty/effective?days=14', {
    events: ['timetable.published', 'timetable.updated', 'timetable.cancelled'],
    refetchOnFocus: true
  });
  const substitutes = useFetch('/api/timetable-changes/substitutes', { refetchOnFocus: true });
  const [changing, setChanging] = useState(null);
  const [message, setMessage] = useState('');

  if (weekly.loading && !weekly.data) return <Loading />;
  if (weekly.error) return <ErrorBox message={weekly.error} onRetry={weekly.reload} />;

  const reloadAll = () => {
    weekly.reload();
    effective.reload();
  };

  return (
    <>
      <PageHeader title="Time table" subtitle="Your weekly schedule, effective changes and substitution invitations" action={<TimetablePdfButton />} />
      <Alert message={message} onClose={() => setMessage('')} />
      <TimetableGrid
        slots={weekly.data || []}
        title="My weekly schedule"
        onRequestChange={(slot) => setChanging(slot)}
      />
      {effective.error
        ? <ErrorBox message={effective.error} onRetry={effective.reload} />
        : (
          <EffectiveSessions
            sessions={effective.data?.sessions || []}
            title="Effective timetable — next 14 days"
            subtitle="Approved changes, cancellations, reschedules, substitutes and makeups"
            empty="No effective sessions in the next 14 days"
          />
        )}
      <TimetableChangePanel
        role="faculty"
        endpoint="/api/timetable-changes"
        faculty={substitutes.data || []}
        onChanged={reloadAll}
        title="My change requests & substitution invitations"
        subtitle="Request changes to your classes, track HOD review, and respond to substitute invitations"
      />
      {changing && (
        <TimetableChangeForm
          slot={changing}
          faculty={substitutes.data || []}
          onClose={() => setChanging(null)}
          onSaved={(_doc, draft) => {
            setMessage(draft
              ? 'Draft saved. Submit it when you are ready for HOD review.'
              : 'Change request submitted for HOD review.');
            reloadAll();
          }}
        />
      )}
    </>
  );
}
