import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:5001',
      // Uploaded photos/files are served by Express; proxy them too.
      '/uploads': 'http://localhost:5001',
      // Authenticated Socket.IO transport (websocket upgrade included).
      '/socket.io': { target: 'http://localhost:5001', ws: true }
    }
  }
});
