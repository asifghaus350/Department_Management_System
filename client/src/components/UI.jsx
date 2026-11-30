import { useId, useLayoutEffect, useRef } from 'react';

export function PageHeader({ title, subtitle, action }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function Card({ children, className = '', ...props }) {
  return (
    <div className={`card ${className}`} {...props}>
      {children}
    </div>
  );
}

export function Loading() {
  return (
    <div className="state-box">
      <span className="spinner" />
      <p>Loading…</p>
    </div>
  );
}

export function ErrorBox({ message, onRetry }) {
  return (
    <div className="state-box error">
      <p>{message || 'Something went wrong'}</p>
      {onRetry && <button className="btn ghost" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function Empty({ message = 'Nothing to show yet' }) {
  return <div className="state-box muted"><p>{message}</p></div>;
}

export function Alert({ type = 'success', message, onClose }) {
  if (!message) return null;
  return (
    <div className={`alert ${type}`}>
      <span>{message}</span>
      {onClose && <button onClick={onClose} aria-label="Dismiss">×</button>}
    </div>
  );
}

export function Badge({ children, tone = 'neutral' }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function StatCard({ label, value, hint, tone = 'primary' }) {
  return (
    <Card className={`stat-card ${tone}`}>
      <span className="stat-label">{label}</span>
      <strong>{value ?? '—'}</strong>
      {hint && <small>{hint}</small>}
    </Card>
  );
}

function Dialog({ children, className = '', width, titleId, descriptionId, onDismiss }) {
  const ref = useRef(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const dismissBackdrop = (event) => {
    if (event.target !== event.currentTarget) return;
    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
      onDismiss();
    }
  };

  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      style={{ maxWidth: width }}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onMouseDown={dismissBackdrop}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDismiss();
      }}
    >
      {children}
    </dialog>
  );
}

export function Modal({ title, children, onClose, width = 520 }) {
  const titleId = useId();

  return (
    <Dialog titleId={titleId} width={width} onDismiss={onClose}>
      <div className="modal-header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">×</button>
      </div>
      <div className="modal-body">{children}</div>
    </Dialog>
  );
}

export function ConfirmDialog({ message, onConfirm, onCancel }) {
  const titleId = useId();
  const descriptionId = useId();

  return (
    <Dialog className="confirm" titleId={titleId} descriptionId={descriptionId} onDismiss={onCancel}>
      <div className="modal-body">
        <h3 id={titleId}>Are you sure?</h3>
        <p id={descriptionId}>{message}</p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn danger" onClick={onConfirm}>Delete</button>
      </div>
    </Dialog>
  );
}

export function DataTable({ columns, rows, empty = 'No records found' }) {
  if (!rows?.length) return <Empty message={empty} />;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>{columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row._id || index}>
              {columns.map((column) => (
                <td key={column.key}>
                  {column.render ? column.render(row) : row[column.key] ?? '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Field({ label, children, hint }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
