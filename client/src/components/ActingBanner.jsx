import React from 'react';

const fmtDate = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString('en-GB');
};

/** Step 04.5 — Acting HOD / Acting Dean appointment and delegation info. */
export default function ActingBanner({ banner, permissions = [] }) {
  if (!banner) return null;
  const days = banner.remainingDays;
  const urgent = days != null && days <= 3;
  const perms = Array.isArray(banner.delegatedPermissions) ? banner.delegatedPermissions : permissions;
  return (
    <div className={`acting-banner ${urgent ? 'acting-banner-urgent' : ''}`} role="status">
      <div className="acting-banner-head">
        <strong>Acting {banner.actingRole}</strong>
        <span className="acting-banner-pill">{banner.status || 'Active'}</span>
      </div>
      <div className="acting-banner-grid">
        <span><b>Department / School:</b> {banner.departmentId || banner.schoolId || '—'}</span>
        <span><b>College:</b> {banner.collegeId || 'MAIN'}</span>
        <span><b>Valid from:</b> {fmtDate(banner.effectiveStart)}</span>
        <span><b>Valid until:</b> {fmtDate(banner.effectiveEnd)}</span>
        <span><b>Acceptance:</b> {banner.acceptanceStatus || 'Accepted'}</span>
        <span><b>Remaining validity:</b> {days == null ? '—' : days <= 0 ? 'Expiring now' : `${days} day${days === 1 ? '' : 's'}`}</span>
      </div>
      <div className="acting-banner-perms">
        <b>Delegated permissions ({perms.length}):</b>{' '}
        {perms.length ? perms.join(' · ') : 'None — view-only appointment'}
      </div>
    </div>
  );
}
