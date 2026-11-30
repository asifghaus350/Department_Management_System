import { useState } from 'react';
import useFetch from '../../api/useFetch';
import { Badge, Card, DataTable, Empty, ErrorBox, Loading, PageHeader } from '../../components/UI';

export default function StudentLibrary() {
  const books = useFetch('/api/library/books');
  const issues = useFetch('/api/library/issues');
  const [search, setSearch] = useState('');

  if (books.loading || issues.loading) return <Loading />;
  if (books.error) return <ErrorBox message={books.error} onRetry={books.reload} />;

  const rows = (books.data || []).filter((book) =>
    !search || `${book.title} ${book.author || ''} ${book.isbn || ''} ${book.category || ''}`.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <>
      <PageHeader title="Library" subtitle="Browse books and view your issued books" />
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
        <DataTable
          columns={[
            { key: 'title', label: 'Book' },
            { key: 'issueDate', label: 'Issued', render: (r) => new Date(r.issueDate).toLocaleDateString() },
            { key: 'dueDate', label: 'Due', render: (r) => new Date(r.dueDate).toLocaleDateString() },
            { key: 'status', label: 'Status', render: (r) => <Badge tone={r.status === 'Returned' ? 'success' : 'primary'}>{r.status}</Badge> },
            { key: 'fine', label: 'Fine', render: (r) => r.fine ? `₹${r.fine}` : '—' }
          ]}
          rows={issues.data?.rows}
          empty="You have not borrowed any books"
        />
      </Card>
    </>
  );
}
