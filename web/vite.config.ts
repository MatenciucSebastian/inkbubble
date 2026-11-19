import { defineConfig } from 'vite';

// Dev only: `npm run dev` serves the UI on :5173 and forwards the API to the C++ server on :8080.
// The server refuses WebSockets from other origins, so the proxy presents itself as :8080.
export default defineConfig({
  server: {
    proxy: {
      '/rooms': 'http://localhost:8080',
      '/ws': {
        target: 'ws://localhost:8080',
        ws: true,
        changeOrigin: true,
        headers: { origin: 'http://localhost:8080' },
      },
    },
  },
});
