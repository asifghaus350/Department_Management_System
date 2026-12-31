import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import { Alert, Badge, Card, DataTable, Empty, ErrorBox, Loading, PageHeader, StatCard } from '../../components/UI';
import { fmtDate } from '../../utils/format';

export default function StudentLibrary() {
  const books = useFetch('/api/library/books');
  const issues = useFetch('/api/student/library');
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busyId, setBusyId] = useState('');

  if (books.loading || issues.loading) return <Loading />;
  if (books.error) return <ErrorBox message={books.error} onRetry={books.reload} />;

  const rows = (books.data || []).filter((book) =>
    !search || `${book.title} ${book.author || ''} ${book.isbn || ''} ${book.category || ''}`.toLowerCase().includes(search.toLowerCase())
  );

  const returnBook = async (id) => {
    setBusyId(id); setMessage(''); setErrorMessage('');
    try {
      const res = await api.post(`/api/student/library/return/${id}`);
      setMessage(res.data.message || 'Return requested. Hand the book over at the library desk.');
      issues.reload();
    } catch (err) {
      // A failed return is an error, not a success message (C6).
      setErrorMessage(apiMessage(err, 'Could not return book'));
    } finally {
      setBusyId('');
    }
  };

  const summary = issues.data?.summary || {};
  // Unknown (load failed) is shown as "—", never as 0 (C6).
  const count = (n) => (issues.error ? '—' : n || 0);

  return (
    <>
      <PageHeader title="Library" subtitle="Browse books, issued books, due dates and returns" />
      <Alert type="success" message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={errorMessage} onClose={() => setErrorMessage('')} />

      <div className="stat-grid four exam-stats">
        <StatCard label="Issued" value={count(summary.issued)} hint="Currently with you" tone="primary" />
        <StatCard label="Overdue" value={count(summary.overdue)} hint="Return immediately" tone={summary.overdue ? 'rose' : 'teal'} />
        <StatCard label="Returned" value={count(summary.returned)} hint="Your history" tone="neutral" />
        <StatCard
          label="Fine"
          value={issues.error ? '—' : `₹${summary.fine || 0}`}
          hint={summary.overdue ? 'Includes fine still growing on overdue books' : 'Total late fine'}
          tone={summary.fine ? 'rose' : 'teal'}
        />
      </div>

      <Card className="form-card" style={{ marginBottom: 16 }}>
        <input placeholder="Search by title, author, ISBN or category…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </Card>

      <div className="section-heading"><h2>Catalogue</h2><span>{rows.length} books</span></div>
      {rows.length ? (
        <div className="assignment-list">
          {rows.map((book) => (
            <Card key={book._id} className="assignment-card">
              <div className="assignment-top">
                <div><h3>{book.title}</h3><small>{book.author || 'Unknown author'} · {book.category || 'General'}</small></div>
                <Badge tone={book.available > 0 ? 'success' : 'warning'}>{book.available > 0 ? `${book.available} available` : 'Not available'}</Badge>
              </div>
              <div className="hero-meta">
                <span><small>ISBN</small><strong>{book.isbn || '—'}</strong></span>
                <span><small>Rack</small><strong>{book.rack || '—'}</strong></span>
                <span><small>Copies</small><strong>{book.copies}</strong></span>
              </div>
            </Card>
          ))}
        </div>
      ) : <Card><Empty message="No books found" /></Card>}

      <div className="section-heading"><h2>My issued books</h2></div>
      <Card>
        {issues.error ? <ErrorBox message={issues.error} onRetry={issues.reload} /> : (
        <DataTable
          columns={[
            { key: 'title', label: 'Book' },
            { key: 'issueDate', label: 'Issued', render: (r) => fmtDate(r.issueDate) },
            { key: 'dueDate', label: 'Due', render: (r) => fmtDate(r.dueDate) },
            {
              key: 'status', label: 'Status', render: (r) => (
                <Badge tone={r.statusLabel === 'Overdue' ? 'danger' : r.statusLabel === 'Returned' ? 'success' : r.returnRequested ? 'warning' : 'primary'}>
                  {r.statusLabel}{r.overdue && r.lateDays ? ` · ${r.lateDays} day${r.lateDays === 1 ? '' : 's'} late` : ''}
                </Badge>
              )
            },
            { key: 'fine', label: 'Fine', render: (r) => r.fine ? `₹${r.fine}${r.overdue ? ' so far' : ''}` : '—' },
            {
              key: 'actions', label: 'Return', render: (r) => {
                if (r.status !== 'Issued') return '—';
                if (r.returnRequested) return <span className="muted-sm">Waiting for library to confirm</span>;
                return (
                  <button className="btn small primary" disabled={!!busyId} onClick={() => returnBook(r._id)}>
                    {busyId === r._id ? 'Sending…' : 'Request return'}
                  </button>
                );
              }
            }
          ]}
          rows={issues.data?.rows}
          empty="You have not borrowed any books"
        />
        )}
      </Card>
    </>
  );
}
