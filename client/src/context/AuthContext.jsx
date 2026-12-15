import { createContext, useContext, useEffect, useState } from 'react';
import api from '../api/http';

const AuthContext = createContext(null);
const USER_KEY = 'dms_user';
const TOKEN_KEY = 'dms_token';
const AUTH_CHANGED = 'dms:auth-changed';

// The realtime provider listens for this to open/close the authenticated
// connection when the account or active role changes.
const notifyAuthChanged = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AUTH_CHANGED));
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY));
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const sync = () => {
      try { setUser(JSON.parse(localStorage.getItem(USER_KEY))); } catch { setUser(null); }
    };
    window.addEventListener('storage', sync);
    window.addEventListener(AUTH_CHANGED, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(AUTH_CHANGED, sync);
    };
  }, []);

  const login = async (credentials) => {
    const { data } = await api.post('/api/auth/login', credentials);
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    setUser(data.user);
    notifyAuthChanged();
    return data.redirect;
  };

  const logout = () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    setUser(null);
    notifyAuthChanged();
  };

  const switchRole = async (role) => {
    const { data } = await api.post('/api/auth/active-role', { role });
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    setUser(data.user);
    notifyAuthChanged();
    return data.user;
  };

  const changePassword = async (payload) => {
    const { data } = await api.post('/api/auth/change-password', payload);
    return data;
  };

  const updateLocalUser = (patch) => {
    const next = { ...user, ...patch };
    localStorage.setItem(USER_KEY, JSON.stringify(next));
    setUser(next);
  };

  return (
    <AuthContext.Provider value={{ user, login, logout, changePassword, updateLocalUser, switchRole }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
