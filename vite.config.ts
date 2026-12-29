import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Some public data services do not send browser CORS headers. The dev and
// preview servers proxy these paths to them so the app can fetch the data.
const proxy = {
  '/hearham': {
    target: 'https://hearham.com',
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/hearham/, ''),
  },
  '/usace/nid': {
    target: 'https://geospatial.sec.usace.army.mil',
    changeOrigin: true,
    rewrite: (path: string) =>
      path.replace(/^\/usace\/nid/, '/dls/rest/services/NID/National_Inventory_of_Dams_Public_Service'),
  },
};

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    port: 5173,
    open: false,
    proxy,
  },
  preview: {
    port: 4173,
    proxy,
  },
  build: {
    target: 'es2019',
    chunkSizeWarningLimit: 2500,
  },
});
