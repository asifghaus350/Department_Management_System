import axios from 'axios';

// Page code passes full paths like /api/students; the Vite proxy forwards /api to Express.
const api = axios.create({
  baseURL: '',
  headers: { 'Content-Type': 'application/json' }
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('dms_token');
    if (token && !config.headers.Authorization) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const currentToken = localStorage.getItem('dms_token');
    const requestToken = error.config?.headers?.Authorization;
    if (error.response?.status === 401 && !error.config?.url?.includes('/auth/login')
        && requestToken === `Bearer ${currentToken}`) {
      localStorage.removeItem('dms_token');
      localStorage.removeItem('dms_user');
      window.dispatchEvent(new Event('dms:auth-changed'));
      if (!window.location.pathname.includes('/login')) window.location.replace('/login');
    }
    return Promise.reject(error);
  }
);

export const apiMessage = (error, fallback = 'Something went wrong') =>
  error.response?.data?.message || fallback;

// Server-generated documents need the Bearer header, so plain <a href> links
// cannot be used. Fetch the bytes with the axios client, then save / open them.
export async function downloadFile(path, filename) {
  const response = await api.get(path, { responseType: 'blob' });
  const url = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || path.split('/').pop();
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function openBlob(path) {
  const response = await api.get(path, { responseType: 'blob' });
  const url = URL.createObjectURL(response.data);
  window.open(url, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export default api;
