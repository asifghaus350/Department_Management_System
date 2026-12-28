import { useState } from 'react';
import api, { apiMessage } from '../../api/http';
import useFetch from '../../api/useFetch';
import {
  Alert, Badge, Card, ConfirmDialog, DataTable, ErrorBox, Field, Loading, Modal, PageHeader, StatCard
} from '../../components/UI';

const EMPTY_BOOK = { title: '', author: '', isbn: '', category: '', publisher: '', year: '', rack: '', copies: 1, available: 1 };
const EMPTY_ISSUE = { bookId: '', memberId: '', memberRole: 'student', days: 14 };

export default function AdminLibrary() {
  const [tab, setTab] = useState('books');
  const books = useFetch('/api/library/books');
  const issues = useFetch('/api/library/issues');
  const stats = useFetch('/api/library/stats');
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [issueForm, setIssueForm] = useState({ ...EMPTY_ISSUE });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (books.loading || issues.loading || stats.loading) return <Loading />;
  if (books.error) return <ErrorBox message={books.error} onRetry={books.reload} />;

  const saveBook = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload = { ...editing, copies: Number(editing.copies), available: Number(editing.available) };
      if (editing._id) await api.put(`/api/library/books/${editing._id}`, payload);
      else await api.post('/api/library/books', payload);
      setEditing(null);
      setMessage('Book saved');
      books.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not save book')); }
    finally { setBusy(false); }
  };

  const confirmDelete = async () => {
    try {
      await api.delete(`/api/library/books/${deleting._id}`);
      setDeleting(null);
      books.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not delete book')); }
  };

  const issue = async (event) => {
    event.preventDefault();
    setError('');
    try {
      const { data } = await api.post('/api/library/issue', {
        ...issueForm,
        days: Number(issueForm.days)
      });
      setMessage(`Issued "${data.title}" to ${data.memberName}`);
      setIssueForm({ ...EMPTY_ISSUE });
      issues.reload();
      books.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not issue book')); }
  };

  const returnBook = async (row) => {
    try {
      const { data } = await api.post(`/api/library/return/${row._id}`);
      setMessage(data.fine ? `Returned with fine ₹${data.fine}` : 'Book returned');
      issues.reload();
      books.reload();
      stats.reload();
    } catch (err) { setError(apiMessage(err, 'Could not return book')); }
  };

  const bookColumns = [
    { key: 'title', label: 'Title' },
    { key: 'author', label: 'Author', render: (r) => r.author || '—' },
    { key: 'isbn', label: 'ISBN', render: (r) => r.isbn || '—' },
    { key: 'category', label: 'Category', render: (r) => r.category || '—' },
    { key: 'copies', label: 'Copies' },
    { key: 'available', label: 'Available', render: (r) => <Badge tone={r.available > 0 ? 'success' : 'warning'}>{r.available}</Badge> },
    { key: 'actions', label: 'Actions', render: (r) => (
      <div className="row-actions">
        <button className="btn small ghost" onClick={() => setEditing({ ...r })}>Edit</button>
        <button className="btn small danger-ghost" onClick={() => setDeleting(r)}>Delete</button>
      </div>
    ) }
  ];

  const issueColumns = [
    { key: 'title', label: 'Book' },
    { key: 'memberName', label: 'Member' },
    { key: 'memberRole', label: 'Role' },
    { key: 'issueDate', label: 'Issued', render: (r) => new Date(r.issueDate).toLocaleDateString() },
    { key: 'dueDate', label: 'Due', render: (r) => new Date(r.dueDate).toLocaleDateString() },
    { key: 'status', label: 'Status', render: (r) => (r.status === 'Issued' && r.returnRequestedAt
      ? <Badge tone="warning">Return requested {new Date(r.returnRequestedAt).toLocaleDateString()}</Badge>
      : <Badge tone={r.status === 'Returned' ? 'success' : 'primary'}>{r.status}</Badge>) },
    { key: 'fine', label: 'Fine', render: (r) => r.fine ? `₹${r.fine}` : '—' },
    { key: 'actions', label: 'Actions', render: (r) => r.status === 'Issued' ? (
      <button className="btn small primary" onClick={() => returnBook(r)}>{r.returnRequestedAt ? 'Confirm received' : 'Return'}</button>
    ) : '—' }
  ];

  return (
    <>
      <PageHeader title="Library" subtitle="Books, issues and returns" />
      <Alert message={message} onClose={() => setMessage('')} />
      <Alert type="error" message={error} onClose={() => setError('')} />
      <div className="stat-grid four">
        <StatCard label="Titles" value={stats.data?.titles} tone="primary" />
        <StatCard label="Total copies" value={stats.data?.copies} tone="violet" />
        <StatCard label="Issued" value={stats.data?.issued} tone="amber" />
        <StatCard label="Overdue" value={stats.data?.overdue} tone="rose" />
      </div>

      <div className="tabs">
        <button className={tab === 'books' ? 'active' : ''} onClick={() => setTab('books')}>Books</button>
        <button className={tab === 'issues' ? 'active' : ''} onClick={() => setTab('issues')}>Issues & returns</button>
      </div>

      {tab === 'books' && (
        <Card>
          <div className="card-title"><h2>Books</h2><button className="btn small primary" onClick={() => setEditing({ ...EMPTY_BOOK })}>+ Add book</button></div>
          <DataTable columns={bookColumns} rows={books.data} empty="No books yet" />
        </Card>
      )}

      {tab === 'issues' && (
        <>
          <Card className="form-card">
            <form onSubmit={issue} className="form-grid">
              <Field label="Book">
                <select required value={issueForm.bookId} onChange={(e) => setIssueForm({ ...issueForm, bookId: e.target.value })}>
                  <option value="">Select book</option>
                  {(books.data || []).map((b) => <option key={b._id} value={b._id} disabled={b.available <= 0}>{b.title} ({b.available})</option>)}
                </select>
              </Field>
              <Field label="Member role">
                <select value={issueForm.memberRole} onChange={(e) => setIssueForm({ ...issueForm, memberRole: e.target.value })}>
                  <option value="student">Student</option><option value="faculty">Faculty</option>
                </select>
              </Field>
              <Field label="Member ID"><input required value={issueForm.memberId} onChange={(e) => setIssueForm({ ...issueForm, memberId: e.target.value })} placeholder="Roll no / Faculty ID" /></Field>
              <Field label="Days"><input type="number" min="1" value={issueForm.days} onChange={(e) => setIssueForm({ ...issueForm, days: e.target.value })} /></Field>
              <div className="form-actions"><button className="btn primary">Issue book</button></div>
            </form>
          </Card>
          <Card>
            <div className="card-title"><h2>Issued books</h2><span>{issues.data?.rows?.length || 0} records</span></div>
            <DataTable columns={issueColumns} rows={issues.data?.rows} empty="No issues yet" />
          </Card>
        </>
      )}

      {editing && (
        <Modal title={editing._id ? 'Edit book' : 'Add book'} onClose={() => setEditing(null)} width={620}>
          <form onSubmit={saveBook} className="form-grid">
            {[
              ['title', 'Title'], ['author', 'Author'], ['isbn', 'ISBN'], ['category', 'Category'],
              ['publisher', 'Publisher'], ['year', 'Year'], ['rack', 'Rack']
            ].map(([key, label]) => (
              <Field key={key} label={label}>
                <input required={key === 'title'} value={editing[key] || ''} onChange={(e) => setEditing({ ...editing, [key]: e.target.value })} />
              </Field>
            ))}
            <Field label="Copies"><input type="number" min="0" value={editing.copies} onChange={(e) => setEditing({ ...editing, copies: e.target.value })} /></Field>
            <Field label="Available"><input type="number" min="0" value={editing.available} onChange={(e) => setEditing({ ...editing, available: e.target.value })} /></Field>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save book'}</button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && <ConfirmDialog message={`Delete "${deleting.title}"?`} onConfirm={confirmDelete} onCancel={() => setDeleting(null)} />}
    </>
  );
}
