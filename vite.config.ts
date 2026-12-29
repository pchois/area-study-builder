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

// Content-Security-Policy for the built site only (Vite dev injects inline
// scripts, so applying this in dev would break HMR). It limits where scripts,
// styles, map tiles and study data may be loaded from / sent to: an injected
// script could no longer read localStorage and post it to an arbitrary host.
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://geocoding.geo.census.gov",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tile.openstreetmap.org https://a.tile.opentopomap.org https://b.tile.opentopomap.org https://c.tile.opentopomap.org https://prd-tnm.s3.amazonaws.com",
  "font-src 'self' data:",
  [
    "connect-src 'self'",
    'https://geocoding.geo.census.gov',
    'https://tile.openstreetmap.org',
    'https://nominatim.openstreetmap.org',
    'https://photon.komoot.io',
    'https://tigerweb.geo.census.gov',
    'https://api.censusreporter.org',
    'https://query.wikidata.org',
    'https://overpass.openstreetmap.fr',
    'https://overpass.private.coffee',
    'https://overpass.kumi.systems',
    'https://*.arcgis.com',
    'https://www.fema.gov',
    'https://earthquake.usgs.gov',
    'https://epqs.nationalmap.gov',
    'https://api.weather.gov',
    'https://power.larc.nasa.gov',
    'https://air-quality-api.open-meteo.com',
    'https://archive-api.open-meteo.com',
    'https://geospatial.sec.usace.army.mil',
    'https://hearham.com',
    'https://imagery.pasda.psu.edu',
    // Routing + elevation for the travel/evacuation route planner
    'https://valhalla1.openstreetmap.de',
    'https://routing.openstreetmap.de',
    'https://api.open-meteo.com',
    'https://overpass-api.de',
    // Topographic map sheets (USGS US Topo quad lookup)
    'https://tnmaccess.nationalmap.gov',
  ].join(' '),
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function cspPlugin() {
  return {
    name: 'inject-csp-meta',
    apply: 'build' as const,
    transformIndexHtml(html: string) {
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), cspPlugin()],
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
    // MapLibre GL JS 5.x uses BigInt literals, which require ES2020 output.
    target: 'es2020',
    chunkSizeWarningLimit: 2500,
  },
});
