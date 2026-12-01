// Builds www/ for the Android app: the web app plus the vendored libraries the server would
// normally serve from node_modules. Run with `npm run build:web`.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'www');

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'public'), OUT, { recursive: true });

const vendor = [
  ['maplibre-gl/dist/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.js'],
  ['maplibre-gl/dist/maplibre-gl.css', 'vendor/maplibre/maplibre-gl.css'],
  ['@capacitor/core/dist/capacitor.js', 'vendor/capacitor/capacitor.js'],
];
for (const [from, to] of vendor) {
  const dest = path.join(OUT, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'node_modules', from), dest);
}
console.log('Built www/');
