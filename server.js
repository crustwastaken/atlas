// Atlas — minimal static server. No dependencies at runtime beyond Node, no request logging.
// MapLibre is served from the local install so the browser doesn't contact a JS CDN.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const geo = require('./geo.js');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 5173;
const MOUNTS = {
  '/vendor/maplibre/': path.join(ROOT, 'node_modules', 'maplibre-gl', 'dist'),
  '/vendor/capacitor/': path.join(ROOT, 'node_modules', '@capacitor', 'core', 'dist'),
  '/': path.join(ROOT, 'public'),
};

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

// Licence texts shown in Settings → Open-source licences (the app build copies the same files).
const LICENCE_FILES = {
  '/licenses/LICENSE.txt': path.join(ROOT, 'LICENSE'),
  '/licenses/THIRD_PARTY_NOTICES.txt': path.join(ROOT, 'THIRD_PARTY_NOTICES.md'),
};

// Map data comes from OpenFreeMap, satellite imagery (only when chosen) from EOX or MapTiler, and
// live traffic (only with the user's HERE key) from HERE;
// everything else is same-origin.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tiles.maps.eox.at https://api.maptiler.com https://traffic.maps.hereapi.com",
  "connect-src 'self' https://tiles.openfreemap.org https://tiles.maps.eox.at https://api.maptiler.com https://traffic.maps.hereapi.com",
  "worker-src blob:",
  "child-src blob:",
].join('; ');

function send(res, status, body, type) {
  res.writeHead(status, {
    'Content-Type': type, 'Content-Security-Policy': CSP,
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self)',
  });
  res.end(body);
}

function resolve(pathname) {
  for (const prefix of Object.keys(MOUNTS)) {
    if (!pathname.startsWith(prefix)) continue;
    const base = MOUNTS[prefix];
    let rel = pathname.slice(prefix.length) || 'index.html';
    const file = path.normalize(path.join(base, rel));
    return file.startsWith(base + path.sep) ? file : null;
  }
  return null;
}

const API = { '/api/search': geo.search, '/api/reverse': geo.reverse, '/api/place': geo.place, '/api/route': geo.route };

async function handleApi(handler, url, res) {
  const json = (status, body) => {
    res.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(body));
  };
  try {
    json(200, await handler(url.searchParams));
  } catch (e) {
    json(e instanceof geo.HttpError ? e.status : 500, { error: e instanceof geo.HttpError ? e.message : 'internal' });
  }
}

const server = http.createServer((req, res) => {
  let url, pathname;
  try { url = new URL(req.url, 'http://localhost'); pathname = decodeURIComponent(url.pathname); }
  catch { return send(res, 400, 'Bad request', 'text/plain'); }
  if (API[pathname]) {
    if (req.method !== 'GET') return send(res, 405, 'Method not allowed', 'text/plain');
    return handleApi(API[pathname], url, res);
  }
  if (pathname === '/version.js') { // the app build writes the same file into www/
    const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    return send(res, 200, `window.ATLAS_VERSION = ${JSON.stringify(version)};\n`, TYPES['.js']);
  }
  const file = LICENCE_FILES[pathname] || resolve(pathname);
  if (!file) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, data, TYPES[path.extname(file)] || 'application/octet-stream');
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Atlas on http://localhost:${PORT}`));
}

module.exports = { server };
