import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api, { apiMessage } from '../api/http.js';
import { useAuth } from './AuthContext.jsx';

const AuthorityContext = createContext(null);

/**
 * Step 04.5 — live effective authority for the browser.
 * Mirrors server-side resolution only for UI gating; every protected action
 * is still verified by the server on each request.
 */
export function AuthorityProvider({ children }) {
  const { user, switchRole } = useAuth();
  const [authority, setAuthority] = useState(null);
  const [actingBanner, setActingBanner] = useState(null);
  const [permissions, setPermissions] = useState([]);
  const [validRoles, setValidRoles] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const refreshAuthority = useCallback(async () => {
    if (!user) {
      setAuthority(null);
      setActingBanner(null);
      setPermissions([]);
      setValidRoles([]);
      return null;
    }
    setLoading(true);
    try {
      const { data } = await api.get('/api/authority/effective');
      setAuthority(data.authority || null);
      setActingBanner(data.actingBanner || null);
      setPermissions(Array.isArray(data.permissions) ? data.permissions : []);
      setValidRoles(Array.isArray(data.roles) ? data.roles : []);
      setError('');
      return data;
    } catch (err) {
      setError(apiMessage(err, 'Could not verify current authority'));
      setAuthority(null);
      setActingBanner(null);
      setPermissions([]);
      setValidRoles([]);
      return null;
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    refreshAuthority();
    // Check expiry while a page/modal stays open (no re-login required).
    const interval = setInterval(() => {
      if (actingBanner?.effectiveEnd && new Date(actingBanner.effectiveEnd).getTime() <= Date.now()) {
        refreshAuthority();
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [refreshAuthority, actingBanner?.effectiveEnd]);

  const hasPermission = useCallback((key) => Array.isArray(key)
    ? key.every((p) => permissions.includes(p))
    : permissions.includes(key), [permissions]);

  const safeSwitchRole = useCallback(async (role) => {
    const result = await switchRole(role);
    await refreshAuthority();
    return result;
  }, [switchRole, refreshAuthority]);

  const value = useMemo(() => ({
    authority, actingBanner, permissions, validRoles, error, loading,
    hasPermission, refreshAuthority, switchRole: safeSwitchRole
  }), [authority, actingBanner, permissions, validRoles, error, loading,
    hasPermission, refreshAuthority, safeSwitchRole]);

  return <AuthorityContext.Provider value={value}>{children}</AuthorityContext.Provider>;
}

export const useAuthority = () => useContext(AuthorityContext) || {
  authority: null, actingBanner: null, permissions: [], validRoles: [],
  error: '', loading: false, hasPermission: () => false,
  refreshAuthority: async () => null, switchRole: async () => null
};
