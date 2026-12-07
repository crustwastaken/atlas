// Atlas — Phase 2: map shell with search bar, layers, bottom navigation, place cards and saved places.
// Location is requested only when the user taps the locate button, stays on the device, and is never stored.
// Saved places and preferences live only in this browser's localStorage.
'use strict';

const STYLE_BASE = 'https://tiles.openfreemap.org/styles/';
const LAYERS = {
  standard: { label: 'Standard', hint: 'Follows light/dark theme', light: 'liberty', dark: 'dark' },
  bright: { label: 'Bright', hint: 'Detailed, colourful', light: 'bright', dark: 'bright' },
  positron: { label: 'Light grey', hint: 'Low-contrast background', light: 'positron', dark: 'positron' },
  fiord: { label: 'Night', hint: 'Dark blue', light: 'fiord', dark: 'fiord' },
  // Satellite imagery under the roads and labels of the dark style (light text reads well on
  // photos). EOX Sentinel-2 by default; sharp MapTiler imagery with the user's own key.
  satellite: {
    label: 'Satellite', light: 'dark', dark: 'dark', satellite: true,
    get hint() { return mapTilerSatellite() ? 'Sharp imagery from MapTiler (your key)' : '10 m imagery from EOX, blurry up close'; },
  },
  // MapTiler's own map styles, with the user's key. Only listed once the key is connected and
  // MapTiler confirmed the style is available to it (see connectMapTiler).
  mtStreets: { label: 'Streets (MapTiler)', hint: 'Detailed street map', maptiler: 'streets' },
  mtOutdoor: { label: 'Outdoor (MapTiler)', hint: 'Hills, contours and trails', maptiler: 'outdoor' },
};
// Whether a layer can be shown right now (MapTiler styles need a connected key that supports them).
const layerAvailable = (id) => {
  const l = LAYERS[id];
  if (!l) return false;
  if (!l.maptiler) return true;
  return !!(prefs.maptiler && prefs.maptiler.styles && prefs.maptiler.styles[l.maptiler] && !mapTilerDown);
};
// Set for the rest of the session when MapTiler refuses requests (wrong key, monthly limit used up).
let mapTilerDown = false;
const mapTilerSatellite = () => !!(prefs.maptiler && !mapTilerDown);
const THEMES = { system: 'Match device', light: 'Light', dark: 'Dark' };
const PREFS_KEY = 'atlas.prefs.v1';
const SAVED_KEY = 'atlas.saved.v1';

const $ = (sel) => document.querySelector(sel);
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const wideQuery = window.matchMedia('(min-width: 768px)');

// ---------- storage (best effort; the app works without it) ----------
const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode etc. */ }
  },
  remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
};
const UNITS = { km: 'Kilometres', mi: 'Miles' };
const defaultUnits = /^en-(US|GB|LR)$|^my\b/.test(navigator.language || '') ? 'mi' : 'km';
// Navigation position marker (the "puck"): shape and colour, chosen in Settings.
const MARKERS = { arrow: 'Arrow', dot: 'Dot', car: 'Car' };
const MARKER_COLOURS = { '#0b57d0': 'Blue', '#0f9d8a': 'Teal', '#7b3fe4': 'Purple', '#e8710a': 'Orange', '#d93070': 'Pink' };
const prefs = Object.assign({ theme: 'system', layer: 'standard', units: defaultUnits, mode: 'drive', voice: true, serverUrl: '',
  marker: 'arrow', markerColour: '#0b57d0', shortLinks: 'ask', maptiler: null, here: null, traffic: false,
  locateOnStart: true, lastView: null, updateCheck: true, avoid: { tolls: false, highways: false, ferries: false } },
  store.get(PREFS_KEY, {}));
if (!MARKERS[prefs.marker]) prefs.marker = 'arrow';
if (!MARKER_COLOURS[prefs.markerColour]) prefs.markerColour = '#0b57d0';
if (!prefs.avoid || typeof prefs.avoid !== 'object') prefs.avoid = { tolls: false, highways: false, ferries: false };
const APP_VERSION = window.ATLAS_VERSION || '0.0.0';
if (!LAYERS[prefs.layer]) prefs.layer = 'standard';
if (!THEMES[prefs.theme]) prefs.theme = 'system';
if (!UNITS[prefs.units]) prefs.units = defaultUnits;
let saved = store.get(SAVED_KEY, []);
if (!Array.isArray(saved)) saved = [];
const savePrefs = () => store.set(PREFS_KEY, prefs);
const persistSaved = () => store.set(SAVED_KEY, saved);

// ---------- small DOM helpers ----------
function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) node.append(c);
  return node;
}
const ICONS = {
  bookmark: 'M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2Z',
  bookmarkOutline: 'M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2Zm0 15-5-2.18L7 18V5h10v13Z',
  copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1Zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2Zm0 16H8V7h11v14Z',
  open: 'M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7ZM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7Z',
  directions: 'M21.71 11.29l-9-9a1 1 0 0 0-1.41 0l-9 9a1 1 0 0 0 0 1.41l9 9a1 1 0 0 0 1.41 0l9-9a1 1 0 0 0 0-1.41ZM14 14.5V12h-4v3H8v-4c0-.55.45-1 1-1h5V7.5l3.5 3.5-3.5 3.5Z',
  arrow: 'M12 3 5 10h4.5v11h5V10H19l-7-7Z',
  flag: 'M14.4 6 14 4H5v17h2v-7h5.6l.4 2h7V6h-5.6Z',
  roundabout: 'M12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-6-6v3l4-4-4-4v3Z',
  volume: 'M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02ZM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77Z',
  volumeOff: 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63Zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71ZM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3ZM12 4 9.91 6.09 12 8.18V4Z',
  pin: 'M15 0C6.7 0 0 6.5 0 14.6 0 25.5 15 40 15 40s15-14.5 15-25.4C30 6.5 23.3 0 15 0Zm0 20a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11Z',
};
function icon(name, viewBox = '0 0 24 24') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// ---------- toast ----------
const toastEl = $('#toast');
let toastTimer = null;
function toast(title, text, ms = 3500) {
  toastEl.replaceChildren(...[el('strong', null, title), text ? el('span', null, text) : null].filter(Boolean));
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
}

// ---------- theme ----------
const isDark = () => prefs.theme === 'dark' || (prefs.theme === 'system' && darkQuery.matches);
function applyTheme() {
  if (prefs.theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', prefs.theme);
  $('meta[name="theme-color"]').setAttribute('content', isDark() ? '#1c1c1e' : '#ffffff');
  updateMapStyle();
}
function styleUrl() {
  const layer = LAYERS[prefs.layer];
  if (layer.maptiler && layerAvailable(prefs.layer)) {
    const s = prefs.maptiler.styles;
    const id = layer.maptiler === 'streets' && isDark() && s.streetsDark ? s.streetsDark : s[layer.maptiler];
    return `https://api.maptiler.com/maps/${id}/style.json?key=${encodeURIComponent(prefs.maptiler.key)}`;
  }
  const free = layer.maptiler ? LAYERS.standard : layer; // a MapTiler style that's unavailable falls back
  return STYLE_BASE + free[isDark() ? 'dark' : 'light'];
}

// ---------- map ----------
let map = null;
let mapReady = false;
let appliedStyle = null;
let styleFailed = false;

// What the map currently shows: the style URL plus the satellite source, because Satellite and
// dark Standard share the same base style and still need a reload when switching between them.
const styleKey = () => styleUrl() + (LAYERS[prefs.layer].satellite ? (mapTilerSatellite() ? '|sat:maptiler' : '|sat:eox') : '');

// MapTiler refused a request (401/403: key problem; 429: limit reached). Fall back to the free
// map and EOX imagery for this session, and say why once.
function mapTilerFailed(status) {
  if (mapTilerDown) return;
  mapTilerDown = true;
  toast(status === 429 ? 'MapTiler limit reached for now' : 'MapTiler didn’t accept your key',
    'Showing the free map instead. Check Settings → MapTiler.', 7000);
  updateMapStyle();
}

function updateMapStyle() {
  if (!map) return;
  const key = styleKey();
  if (key === appliedStyle) return;
  appliedStyle = key;
  styleFailed = false;
  map.setStyle(styleUrl(), { diff: false });
}

// ---------- satellite imagery ----------
const EOX_YEAR = 2025;
function satelliteSource() {
  const mt = mapTilerSatellite() ? prefs.maptiler : null;
  if (mt) {
    return {
      type: 'raster', tiles: [mt.tiles], tileSize: mt.tileSize, minzoom: mt.minzoom, maxzoom: mt.maxzoom,
      attribution: '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noopener">© MapTiler</a> '
        + '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
    };
  }
  return {
    type: 'raster', tileSize: 256, maxzoom: 15,
    tiles: [`https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-${EOX_YEAR}_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg`],
    attribution: `<a href="https://cloudless.eox.at" target="_blank" rel="noopener">EOxCloudless ${EOX_YEAR}</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data ${EOX_YEAR})`,
  };
}

// Puts the imagery at the bottom and hides the style's area fills (land, water, parks, buildings)
// so the photo shows through, keeping roads, boundaries and labels on top.
function addSatelliteIfWanted() {
  // MapTiler's free plan asks for its badge whenever its maps or imagery are shown.
  document.body.classList.toggle('maptiler-on', !!((LAYERS[prefs.layer].satellite && mapTilerSatellite()) || (LAYERS[prefs.layer].maptiler && layerAvailable(prefs.layer))));
  if (!LAYERS[prefs.layer].satellite || map.getSource('atlas-satellite')) return;
  const layers = map.getStyle().layers;
  map.addSource('atlas-satellite', satelliteSource());
  const firstAboveBackground = layers.find((l) => l.type !== 'background');
  map.addLayer({ id: 'atlas-satellite', type: 'raster', source: 'atlas-satellite',
    paint: { 'raster-fade-duration': 150 } }, firstAboveBackground && firstAboveBackground.id);
  for (const l of layers) {
    if (l.type === 'fill' || l.type === 'fill-extrusion') map.setLayoutProperty(l.id, 'visibility', 'none');
    // Roads: the dark style draws them as solid dark bands, which hide the photo. Show them as
    // thin, see-through light lines instead (major roads slightly warmer), like a hybrid map.
    if (l.type === 'line' && l['source-layer'] === 'transportation') {
      map.setPaintProperty(l.id, 'line-color', ['match', ['get', 'class'],
        ['motorway', 'trunk', 'primary'], '#ffe9a8', '#ffffff']);
      map.setPaintProperty(l.id, 'line-opacity', /casing/i.test(l.id) ? 0 : 0.35);
    }
  }
}

// Custom layers go above roads and areas, below the labels drawn after them (styles order their
// layers differently, so "below the first label" isn't enough). Atlas's own layers are skipped.
function labelBeforeId() {
  const layers = map.getStyle().layers;
  let lastShape = -1;
  layers.forEach((l, i) => { if (l.type !== 'symbol' && !l.id.startsWith('atlas-route') && l.id !== 'atlas-traffic') lastShape = i; });
  const label = layers.slice(lastShape + 1).find((l) => l.type === 'symbol');
  return label ? label.id : undefined; // undefined = on top
}

// ---------- live traffic (optional: HERE, with the user's own key) ----------
// A display layer only: coloured roads where traffic is slow or jammed. Routing (Valhalla)
// doesn't use it, so the user compares the route options themselves.
const HERE_TRAFFIC = 'https://traffic.maps.hereapi.com/v3';
const TRAFFIC_REFRESH_MS = 3 * 60 * 1000;
let trafficDown = false; // set for the session when HERE refuses the key or the limit is reached
let trafficTimer = null;
// Atlas's own monthly count of traffic tiles requested, so a user never goes past HERE's free
// 30,000 by accident: traffic switches off at 25,000 until the next month. It may count a few
// tiles HERE served from cache, so it errs on the safe side.
const TRAFFIC_USAGE_KEY = 'atlas.trafficUsage.v1';
const TRAFFIC_MONTHLY_CAP = 25000;
function trafficUsage() {
  const month = new Date().toISOString().slice(0, 7);
  const u = store.get(TRAFFIC_USAGE_KEY, null);
  return u && u.month === month && Number.isFinite(u.tiles) ? u : { month, tiles: 0 };
}
const trafficCapped = () => trafficUsage().tiles >= TRAFFIC_MONTHLY_CAP;
function countTrafficTile() {
  const u = trafficUsage();
  u.tiles += 1;
  store.set(TRAFFIC_USAGE_KEY, u);
  if (u.tiles === TRAFFIC_MONTHLY_CAP) {
    toast('Traffic paused until next month', 'Atlas stopped at 25,000 traffic tiles so you stay within HERE’s free 30,000.', 8000);
    setTimeout(updateTraffic, 0);
  }
}
const trafficOn = () => !!(prefs.here && prefs.traffic && !trafficDown && !trafficCapped());

function trafficTiles() {
  const styles = (prefs.here && prefs.here.styles) || [];
  const wanted = LAYERS[prefs.layer].satellite ? 'explore.satellite.day'
    : (prefs.layer === 'fiord' || ((prefs.layer === 'standard' || LAYERS[prefs.layer].maptiler) && isDark())) ? 'explore.night' : 'explore.day';
  // Only roads that are slow or worse are drawn (yellow, red, black): free-flowing roads stay
  // uncoloured, so the blue route still shows and jams stand out.
  const params = new URLSearchParams({ size: '512', minTrafficCongestion: 'heavy', apiKey: prefs.here.key });
  if (styles.includes(wanted)) params.set('style', wanted);
  return `${HERE_TRAFFIC}/flow/mc/{z}/{x}/{y}/png?${params}`;
}

function addTrafficIfWanted() {
  if (!map || !trafficOn() || map.getSource('atlas-traffic')) return;
  try {
    map.addSource('atlas-traffic', {
      type: 'raster', tiles: [trafficTiles()], tileSize: 512, minzoom: 0, maxzoom: prefs.here.maxzoom || 17,
      attribution: `<a href="https://legal.here.com/en-gb/terms/general-content-supplier-terms-and-notices" target="_blank" rel="noopener">© ${new Date().getFullYear()} HERE</a> (traffic)`,
    });
  } catch {
    return; // style not ready yet; style.load adds it
  }
  // Above the route lines, so a jam on a route option shows on that route; below the labels.
  // Not drawn when zoomed out to region level: it would cost tiles and show little.
  map.addLayer({ id: 'atlas-traffic', type: 'raster', source: 'atlas-traffic', minzoom: 9,
    paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 0 } }, labelBeforeId());
}

function removeTraffic() {
  if (!map) return;
  if (map.getLayer('atlas-traffic')) map.removeLayer('atlas-traffic');
  if (map.getSource('atlas-traffic')) map.removeSource('atlas-traffic');
}

// Turns the overlay on or off to match the settings, and keeps it fresh while it's on (HERE
// updates traffic every few minutes; refreshing re-requests only the tiles on screen).
function updateTraffic() {
  removeTraffic();
  addTrafficIfWanted();
  clearInterval(trafficTimer);
  trafficTimer = trafficOn() ? setInterval(() => {
    if (document.hidden || !trafficOn()) return;
    removeTraffic();
    addTrafficIfWanted();
  }, TRAFFIC_REFRESH_MS) : null;
  if (typeof renderDirections === 'function') renderDirections(); // directions.js shows the toggle too
}

function trafficFailed(status) {
  if (trafficDown) return;
  trafficDown = true;
  toast(status === 429 ? 'HERE traffic limit reached for now' : status ? 'HERE didn’t accept your key' : 'HERE stopped sending traffic',
    status ? 'Traffic is off for now. Check Settings → Live traffic.'
      : 'Your key may have been refused or reached its monthly limit. Traffic is off for now; see Settings → Live traffic.', 8000);
  updateTraffic();
}

// HERE answers refused keys and used-up limits without a CORS header, so the browser can't read
// the status. A no-cors request to the health check tells "HERE refused" apart from "offline".
async function hereReachable() {
  try {
    await fetch(`${HERE_TRAFFIC}/health`, { mode: 'no-cors', cache: 'no-store' });
    return true;
  } catch {
    return false;
  }
}

// Called for each traffic tile that fails without a readable status. Several in a row while HERE
// is reachable means the key or the limit, so the overlay is turned off instead of failing quietly.
let trafficErrors = 0;
let trafficProbe = null;
function trafficTileFailed() {
  if (trafficDown || trafficProbe || ++trafficErrors < 6) return;
  trafficProbe = hereReachable().then((up) => {
    trafficProbe = null;
    trafficErrors = 0;
    if (up && navigator.onLine !== false) trafficFailed(0);
  });
}

function setTraffic(on) {
  prefs.traffic = on;
  savePrefs();
  updateTraffic();
  if (on) toast('Traffic on', 'Slow roads are yellow, jams red. Arrival times don’t include traffic.', 5000);
}

function initMap() {
  appliedStyle = styleKey();
  map = new maplibregl.Map({
    container: 'map',
    style: styleUrl(),
    // Reopen where the map was last left (stored on this device only); first launch shows the
    // world and zooms in once your location arrives. No IP-based location lookup.
    center: prefs.lastView ? [prefs.lastView.lng, prefs.lastView.lat] : [20, 20],
    zoom: prefs.lastView ? prefs.lastView.zoom : 1.6,
    attributionControl: { compact: true },
    // Counts HERE traffic tile requests for the monthly safety limit (see trafficUsage).
    transformRequest: (url) => {
      if (/^https:\/\/traffic\.maps\.hereapi\.com\/v3\/flow\//.test(url)) countTrafficTile();
      return { url };
    },
  });
  let viewTimer = null;
  map.on('moveend', () => {
    if (document.body.dataset.nav) return; // the navigation camera isn't a place to come back to
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      const c = map.getCenter();
      prefs.lastView = { lng: +c.lng.toFixed(3), lat: +c.lat.toFixed(3), zoom: +map.getZoom().toFixed(1) };
      savePrefs();
    }, 1000);
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true, showZoom: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl(), 'bottom-left');

  map.on('error', (e) => {
    // MapTiler refusing requests (style, tiles or satellite imagery): fall back to the free map.
    const status = e && e.error && e.error.status;
    const url = (e && e.error && e.error.url) || '';
    // HERE traffic: a refused key or used-up limit turns the overlay off; a missing tile is ignored.
    if (/traffic\.maps\.hereapi\.com/.test(url) || (e && e.sourceId === 'atlas-traffic')) {
      if (status === 401 || status === 403 || status === 429) trafficFailed(status);
      else if (!status) trafficTileFailed();
      return;
    }
    const fromMapTiler = /api\.maptiler\.com/.test(url) || (e && e.sourceId === 'atlas-satellite' && mapTilerSatellite())
      || (LAYERS[prefs.layer].maptiler && layerAvailable(prefs.layer));
    if (fromMapTiler && (status === 401 || status === 403 || status === 429)) { mapTilerFailed(status); return; }
    if (styleFailed || map.isStyleLoaded()) return;
    styleFailed = true;
    toast('Map data unavailable', fromMapTiler ? 'Could not reach MapTiler. Check your connection.' : 'Could not reach tiles.openfreemap.org.', 6000);
    console.warn(e && e.error);
  });

  map.on('style.load', addSatelliteIfWanted);
  map.on('style.load', addPoiLabelsIfMissing);
  map.on('style.load', addTrafficIfWanted);
  map.on('sourcedata', (e) => { if (e.sourceId === 'atlas-traffic' && e.tile) trafficErrors = 0; });
  updateTraffic(); // starts the refresh timer if traffic is on; the layer arrives with the style
  // map.loaded() is false whenever tiles are loading, so remember the one-time 'load' instead.
  map.once('load', () => { mapReady = true; });

  map.on('click', (e) => {
    if (Date.now() - longPressAt < 800) return;
    if (typeof onMapClickForRoutes === 'function' && onMapClickForRoutes(e)) return; // directions.js
    const place = poiAt(e.point);
    if (place) showPlace(place);
    else if (sheet.panel === 'place') sheet.close();
    closeLayers();
  });
  map.on('mousemove', (e) => { map.getCanvas().style.cursor = poiAt(e.point) ? 'pointer' : ''; });
  setupLongPress();
}

// Some OpenFreeMap styles (dark, positron, fiord) draw no place labels. Add a plain label layer
// from the same vector tiles so places are visible and tappable in every style.
function addPoiLabelsIfMissing() {
  const layers = map.getStyle().layers;
  if (layers.some((l) => l['source-layer'] === 'poi' && l.type === 'symbol')) return;
  const sourceId = Object.keys(map.getStyle().sources).find((id) => id === 'openmaptiles') ||
    (layers.find((l) => l['source-layer']) || {}).source;
  const fontLayer = layers.find((l) => l.type === 'symbol' && l.layout && Array.isArray(l.layout['text-font']));
  if (!sourceId || !fontLayer) return;
  const dark = prefs.layer === 'fiord' || prefs.layer === 'satellite' || (prefs.layer === 'standard' && isDark());
  map.addLayer({
    id: 'atlas-poi-labels',
    type: 'symbol',
    source: sourceId,
    'source-layer': 'poi',
    minzoom: 14,
    filter: ['all', ['has', 'name'], ['<=', ['coalesce', ['get', 'rank'], 99], 30]],
    layout: {
      'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
      'text-font': fontLayer.layout['text-font'],
      'text-size': 12,
      'text-max-width': 8,
      'text-padding': 4,
    },
    paint: {
      'text-color': dark ? '#c7c7cc' : '#4a4a4f',
      'text-halo-color': dark ? '#111114' : '#ffffff',
      'text-halo-width': 1.2,
    },
  });
}

// Points of interest come from the OpenMapTiles "poi" layer that is already on screen.
function poiAt(point) {
  const box = [[point.x - 10, point.y - 10], [point.x + 10, point.y + 10]];
  const f = map.queryRenderedFeatures(box).find((x) =>
    x.sourceLayer === 'poi' && x.geometry.type === 'Point' && x.properties.name);
  if (!f) return null;
  const [lng, lat] = f.geometry.coordinates;
  const p = f.properties;
  return {
    id: `${lng.toFixed(6)},${lat.toFixed(6)}`,
    osm: osmFromTileId(f.id),
    name: p['name:latin'] || p.name,
    category: humanise(p.subclass || p.class || 'Place'),
    lng, lat,
  };
}
// OpenFreeMap tiles encode the OSM element as id * 10 + (1 node | 2 way | 3 relation).
function osmFromTileId(id) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const type = { 1: 'N', 2: 'W', 3: 'R' }[id % 10];
  return type ? type + Math.floor(id / 10) : null;
}
const humanise = (s) => String(s).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

// ---------- selected-place pin ----------
let pin = null;
function setPin(place) {
  clearPin();
  const node = el('div', { class: 'pin' }, icon('pin', '0 0 30 40'));
  pin = new maplibregl.Marker({ element: node, anchor: 'bottom' }).setLngLat([place.lng, place.lat]).addTo(map);
}
function clearPin() { if (pin) { pin.remove(); pin = null; } }

// ---------- bottom sheet ----------
const sheet = {
  node: $('#sheet'), body: $('#sheet-body'), title: $('#sheet-title'),
  state: 'closed', panel: null, onClose: null,

  open(panel, title, content, state, onClose) {
    if (this.onClose) { const f = this.onClose; this.onClose = null; f(); }
    this.panel = panel;
    this.onClose = onClose || null;
    this.title.textContent = title;
    this.body.replaceChildren(content);
    this.body.scrollTop = 0;
    this.set(state);
  },
  set(state) {
    this.state = state;
    this.node.dataset.state = state;
    this.node.style.transform = '';
    this.node.setAttribute('aria-hidden', String(state === 'closed'));
    document.body.dataset.sheet = state;
    if (state === 'closed') {
      this.panel = null;
      if (this.onClose) { const f = this.onClose; this.onClose = null; f(); }
      setTab('explore');
    }
  },
  close() { this.set('closed'); },
};

$('#sheet-close').addEventListener('click', () => sheet.close());

// Drag the handle to move between peek, full and closed; tap toggles peek/full.
(function setupDrag() {
  const handle = $('#sheet-handle');
  const node = sheet.node;
  let drag = null;
  const currentY = () => new DOMMatrixReadOnly(getComputedStyle(node).transform).m42;

  handle.addEventListener('pointerdown', (e) => {
    if (sheet.state === 'closed') return;
    drag = { startY: e.clientY, baseY: currentY(), y: currentY(), moved: false };
    handle.setPointerCapture(e.pointerId);
    node.classList.add('dragging');
  });
  handle.addEventListener('pointermove', (e) => {
    // On wide screens the panel is a side card: the handle only toggles size.
    if (!drag || wideQuery.matches) return;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dy) > 5) drag.moved = true;
    drag.y = Math.max(0, drag.baseY + dy);
    node.style.transform = `translateY(${drag.y}px)`;
  });
  const end = () => {
    if (!drag) return;
    node.classList.remove('dragging');
    const d = drag; drag = null;
    if (!d.moved) return sheet.set(sheet.state === 'full' ? 'peek' : 'full');
    const h = node.offsetHeight;
    const peekY = h - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--peek'));
    if (d.y > peekY + 60) sheet.close();
    else if (d.y < peekY / 2) sheet.set('full');
    else sheet.set('peek');
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
})();

// ---------- bottom navigation ----------
const navButtons = document.querySelectorAll('.bottom-nav button');
function setTab(tab) {
  navButtons.forEach((b) => {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}
navButtons.forEach((b) => b.addEventListener('click', () => {
  closeLayers();
  const tab = b.dataset.tab;
  if (tab === 'explore') return sheet.close();
  if (tab === 'saved') showSaved();
  if (tab === 'settings') showSettings();
  setTab(tab);
}));

// ---------- place card ----------
const isSaved = (place) => saved.some((s) => s.id === place.id);

function showPlace(place) {
  map.easeTo({ center: [place.lng, place.lat], padding: sheetPadding(), duration: 400 });

  // Save asks for a name first (prefilled, with Home / Work shortcuts); tapping Saved removes it.
  const saveBtn = el('button', { type: 'button', class: 'chip' });
  const nameRow = el('div', { class: 'name-row', hidden: true });
  const renderSave = () => {
    const on = isSaved(place);
    saveBtn.replaceChildren(icon(on ? 'bookmark' : 'bookmarkOutline'), on ? 'Saved' : 'Save');
    saveBtn.setAttribute('aria-pressed', String(on));
  };
  const commitSave = (name) => {
    const entry = { id: place.id, osm: place.osm || null, dropped: !!place.dropped, name: (name || '').trim() || sheet.title.textContent || place.name,
      category: place.category, address: place.address || null, lng: place.lng, lat: place.lat };
    saved = [entry, ...saved.filter((s) => s.id !== place.id)];
    persistSaved();
    nameRow.hidden = true;
    sheet.title.textContent = entry.name;
    renderSave();
    toast(`Saved as “${entry.name}”`);
  };
  const openNameRow = () => {
    const input = el('input', { type: 'text', class: 'text-input', maxlength: '60', value: sheet.title.textContent || place.name,
      'aria-label': 'Name for this place', enterkeyhint: 'done' });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitSave(input.value); });
    nameRow.replaceChildren(
      el('div', { class: 'field-row' }, input,
        el('button', { type: 'button', class: 'chip primary', onclick: () => commitSave(input.value) }, 'Save')),
      el('div', { class: 'actions quick-names' },
        ['Home', 'Work'].map((n) => el('button', { type: 'button', class: 'chip', onclick: () => commitSave(n) }, n)),
        el('button', { type: 'button', class: 'chip', onclick: () => { nameRow.hidden = true; } }, 'Cancel')),
    );
    nameRow.hidden = false;
    if (sheet.state === 'peek') sheet.set('full');
    input.focus();
    input.select();
  };
  saveBtn.addEventListener('click', () => {
    if (isSaved(place)) {
      saved = saved.filter((s) => s.id !== place.id);
      persistSaved();
      renderSave();
      toast('Removed from Saved');
    } else {
      openNameRow();
    }
  });
  renderSave();

  const coords = `${place.lat.toFixed(6)}, ${place.lng.toFixed(6)}`;
  const osmMatch = /^([NWR])(\d+)$/.exec(place.osm || '');
  const osmUrl = osmMatch
    ? `https://www.openstreetmap.org/${{ N: 'node', W: 'way', R: 'relation' }[osmMatch[1]]}/${osmMatch[2]}`
    : `https://www.openstreetmap.org/?mlat=${place.lat.toFixed(6)}&mlon=${place.lng.toFixed(6)}#map=19/${place.lat.toFixed(6)}/${place.lng.toFixed(6)}`;

  const subtitle = el('p', { class: 'subtitle' }, [place.category, place.address].filter(Boolean).join(' · '));
  const details = el('div', { class: 'section' });
  const content = el('div', null,
    subtitle,
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'chip primary', onclick: () => openDirections(place) },
        icon('directions'), 'Directions'),
      saveBtn,
      el('button', {
        type: 'button', class: 'chip',
        onclick: () => copyText(coords).then(() => toast('Coordinates copied'), () => toast('Could not copy', coords, 6000)),
      }, icon('copy'), 'Copy coordinates'),
      el('a', { class: 'chip', href: osmUrl, target: '_blank', rel: 'noopener noreferrer' }, icon('open'), 'OpenStreetMap'),
    ),
    nameRow,
    details,
  );

  const token = {};
  const renderDetails = (info, message, retry, source) => {
    if (placeToken !== token) return; // another place was opened meanwhile
    const rows = [['Type', place.category]];
    if (info) {
      if (info.address) rows.push(['Address', info.address]);
      if (info.hours) rows.push(['Hours', formatHours(info.hours)]);
      if (info.phone) rows.push(['Phone', phoneLink(info.phone)]);
      if (info.website) rows.push(['Website', el('a', { href: info.website, target: '_blank', rel: 'noopener noreferrer' }, prettyUrl(info.website))]);
      if (info.cuisine) rows.push(['Cuisine', info.cuisine]);
      if (info.wheelchair) rows.push(['Access', WHEELCHAIR[info.wheelchair] || humanise(info.wheelchair)]);
    }
    rows.push(['Location', coords]);
    details.replaceChildren(...[
      el('h3', null, 'Details'),
      el('dl', { class: 'facts' }, rows.map(([k, v]) => [el('dt', null, k), el('dd', null, v)])),
      message ? el('p', { class: 'muted' }, message, retry
        ? el('button', { type: 'button', class: 'link-btn', onclick: retry }, 'Try again') : null) : null,
      info ? el('p', { class: 'muted small' }, source || 'Details from OpenStreetMap contributors, via Nominatim. They may be out of date.') : null,
    ].filter(Boolean));
  };

  // Dropped pins: look up the nearest address for the title and details.
  const loadAddress = () => {
    renderDetails(null, 'Looking up the address…');
    AtlasAPI.reverse({ lat: place.lat, lon: place.lng })
      .then((data) => {
        if (placeToken !== token) return;
        const r = (data.results || [])[0];
        if (!r) return renderDetails(null, 'No address found nearby.');
        place.address = [r.name, r.address].filter(Boolean).join(', ');
        if (!isSaved(place) && !place.fixedName) sheet.title.textContent = r.name;
        subtitle.textContent = [place.category, r.address].filter(Boolean).join(' · ');
        renderDetails({ address: [r.name, r.address].filter(Boolean).join(', ') },
          null, null, 'Nearest address from OpenStreetMap, via Photon. It may not be exact.');
      })
      .catch(() => renderDetails(null, 'Couldn’t look up the address. ', loadAddress));
  };

  const load = () => {
    if (place.dropped) return loadAddress();
    if (!place.osm) return renderDetails(null, 'No further details for this place.');
    renderDetails(null, 'Loading details…');
    AtlasAPI.place(place.osm)
      .then((data) => {
        if (placeToken !== token) return;
        if (data.name && data.name !== place.name) sheet.title.textContent = data.name; // tiles can lag behind OSM
        if (data.address && !place.address) subtitle.textContent = [place.category, data.address].join(' · ');
        renderDetails(data);
      })
      .catch((e) => {
        if (e.status === 404) return renderDetails(null, 'OpenStreetMap has no further details for this place.');
        renderDetails(null, e.status === 429 || e.status === 503
          ? 'The details server is busy. ' : 'Details aren’t available right now. ', load);
      });
  };

  // Opening the sheet runs the previous panel's cleanup first, so claim the token afterwards.
  sheet.open('place', place.name, content, 'peek', () => { placeToken = null; clearPin(); search.setLabel(null); });
  placeToken = token;
  setPin(place);
  // A saved place keeps the name the user gave it.
  const savedEntry = saved.find((s) => s.id === place.id);
  if (savedEntry) sheet.title.textContent = savedEntry.name;
  load();
}

// Long-press (or right-click) anywhere on the map drops a pin there.
function dropPin(lngLat) {
  if (document.body.dataset.nav) return;
  if (navigator.vibrate) navigator.vibrate(25);
  const lng = lngLat.lng; const lat = lngLat.lat;
  showPlace({ id: `${lng.toFixed(6)},${lat.toFixed(6)}`, osm: null, dropped: true,
    name: 'Dropped pin', category: 'Dropped pin', lng, lat });
}

function setupLongPress() {
  const HOLD_MS = 500;
  let timer = null; let start = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  map.on('touchstart', (e) => {
    cancel();
    if (!e.originalEvent.touches || e.originalEvent.touches.length !== 1) return;
    start = e.point;
    const lngLat = e.lngLat;
    timer = setTimeout(() => { timer = null; longPressAt = Date.now(); dropPin(lngLat); }, HOLD_MS);
  });
  map.on('touchmove', (e) => {
    if (timer && start && Math.hypot(e.point.x - start.x, e.point.y - start.y) > 10) cancel();
  });
  map.on('touchend', cancel);
  map.on('touchcancel', cancel);
  map.on('movestart', (e) => { if (e.originalEvent) cancel(); });
  // Mouse right-click; also fired by some browsers on long-press, so skip if the touch timer already ran.
  map.on('contextmenu', (e) => {
    if (Date.now() - longPressAt < 1500) return;
    longPressAt = Date.now();
    dropPin(e.lngLat);
  });
}
let longPressAt = 0; // the tap that ends a long-press must not close the new card

let placeToken = null;
const WHEELCHAIR = {
  yes: 'Wheelchair accessible', designated: 'Wheelchair accessible',
  limited: 'Partly wheelchair accessible', no: 'Not wheelchair accessible',
};
const DAYS = { Mo: 'Mon', Tu: 'Tue', We: 'Wed', Th: 'Thu', Fr: 'Fri', Sa: 'Sat', Su: 'Sun', PH: 'Public holidays' };

// OSM opening_hours shown as written, one rule per line, with readable day names.
// It isn't parsed into "open now" because the full syntax is complex and a wrong answer is worse than none.
function formatHours(raw) {
  const frag = document.createDocumentFragment();
  raw.split(';').map((s) => s.trim()).filter(Boolean).forEach((rule, i) => {
    if (i) frag.append(el('br'));
    frag.append(rule.replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (d) => DAYS[d]).replace(/\boff\b/g, 'closed'));
  });
  return frag;
}
function phoneLink(raw) {
  const first = raw.split(';')[0].trim();
  const dial = first.replace(/[^\d+]/g, '');
  return dial.length >= 5 ? el('a', { href: 'tel:' + dial }, first) : first;
}
function prettyUrl(u) {
  try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + (x.pathname.length > 1 ? x.pathname.replace(/\/$/, '') : ''); }
  catch { return u; }
}

function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  return Promise.reject(new Error('clipboard unavailable'));
}
function sheetPadding() {
  return wideQuery.matches ?{ left: 420, top: 0, right: 0, bottom: 0 } : { bottom: 200, top: 0, left: 0, right: 0 };
}

// ---------- saved places ----------
function showSaved() {
  const list = el('ul', { class: 'list' });
  const render = () => {
    if (!saved.length) {
      list.replaceChildren(el('li', { class: 'empty' },
        'No saved places yet. Tap a place and choose Save, or press and hold anywhere on the map (like your home) to drop a pin and save it.'));
      return;
    }
    list.replaceChildren(...saved.map((p) => el('li', null,
      el('button', {
        type: 'button',
        onclick: () => { map.jumpTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 16) }); showPlace({ ...p }); },
      }, el('strong', null, p.name), el('small', null, [p.dropped ? null : p.category, p.address].filter(Boolean).join(' · ') || p.category)),
      el('button', {
        type: 'button', class: 'icon-btn', 'aria-label': `Remove ${p.name}`,
        onclick: () => { saved = saved.filter((s) => s.id !== p.id); persistSaved(); render(); },
      }, icon('bookmark')),
    )));
  };
  render();
  sheet.open('saved', 'Saved', el('div', null,
    el('p', { class: 'subtitle' }, 'Stored only on this device. Never uploaded.'), list), 'full');
}

// ---------- settings ----------
function radioGroup(options, current, onPick) {
  const group = el('div', { role: 'radiogroup' });
  const render = (value) => group.replaceChildren(...Object.entries(options).map(([key, o]) => el('button', {
    type: 'button', role: 'radio', class: 'option', 'aria-checked': String(key === value),
    onclick: () => { onPick(key); render(key); },
  }, el('span', { class: 'dot' }), el('span', null, typeof o === 'string' ? o : o.label,
    o.hint ? el('small', null, o.hint) : null))));
  render(current);
  return group;
}

// The privacy text describes whichever connection mode is in use right now.
function privacySection() {
  const viaServer = AtlasAPI.connection().proxy;
  const route = viaServer
    ? (AtlasAPI.native ? 'through your Atlas server' : 'through the Atlas server')
    : 'directly from this phone';
  const ipNote = viaServer
    ? 'They see the server’s IP address, not yours. The Atlas server doesn’t log or store requests.'
    : 'They can see your IP address. To hide it, set up your own Atlas server under Connection.';
  return el('div', { class: 'section' },
    el('h3', null, 'Privacy'),
    el('p', null, 'Atlas has no ads, analytics, accounts or tracking.'),
    el('p', null, 'Map images come straight from OpenFreeMap (tiles.openfreemap.org), which sees your IP address and which areas of the map you view.'),
    el('p', null, 'Satellite view (only when you choose it) loads imagery straight from EOX (tiles.maps.eox.at), or from MapTiler (api.maptiler.com) with your own key. That provider sees your IP address and the areas you view; MapTiler also sees your key.'),
    el('p', null, 'Live traffic (only if you add a HERE key and switch it on) loads traffic images straight from HERE (traffic.maps.hereapi.com), which sees your IP address, your key and the areas you view, about every 3 minutes while it’s on.'),
    AtlasAPI.native ? el('p', null, 'If update checks are on, Atlas asks GitHub (api.github.com) once a day for the latest version number. GitHub sees your IP address; nothing else is sent.') : null,
    el('p', null, 'Atlas remembers where you last left the map, on this device only, so it reopens there.'),
    el('p', null, `Searches, place details and directions go ${route} to Photon (photon.komoot.io), Nominatim (nominatim.openstreetmap.org) and Valhalla (valhalla1.openstreetmap.de). ${ipNote}`),
    el('p', null, 'They see your search text, the map centre rounded to about 1 km, the places you open, the spot where you drop a pin (to find its address), and the exact start and end of each route. During guidance, Valhalla also sees your position whenever you leave the route and Atlas asks for a new one.'),
    el('p', null, AtlasAPI.native
      ? 'Location is only used when you tap the location button, ask for directions, or navigate. During navigation Atlas keeps using GPS in the background and shows a notification while it does. Atlas never stores your location or keeps a history.'
      : 'Location is only used when you tap the location button, ask for directions, or navigate. Atlas never stores it or keeps a history.'),
    el('p', null, 'Spoken directions use your device’s built-in voice.'),
    AtlasAPI.native ? el('p', null, 'Links you open in Atlas are read on this device. Only Google short links (maps.app.goo.gl) need a request to Google to find where they point, and Atlas asks first unless you chose “Always”.') : null,
    el('p', null, 'Saved places and settings stay on this device.'),
  );
}

// App only: shows what Android reports and tries a quick and a precise fix. Nothing is sent anywhere.
function locationCheckSection() {
  const out = el('div', { class: 'check-results' });
  const line = (label, value) => out.append(el('div', { class: 'check-line' }, el('span', null, label), el('strong', null, value)));
  const run = async () => {
    out.replaceChildren(el('p', { class: 'muted' }, 'Checking…'));
    const d = await AtlasLocation.diagnostics();
    out.replaceChildren();
    if (d && !d.error) {
      const yn = (v) => (v ? 'Yes' : 'No');
      line('Google Play services', yn(d.playServices));
      line('Precise permission', yn(d.finePermission));
      line('Approximate permission', yn(d.coarsePermission));
      line('Location switched on', yn(d.locationOn));
      line('GPS provider', yn(d.gpsProvider));
      line('Network (Wi-Fi/mast) provider', yn(d.networkProvider));
      line('Android version (API)', String(d.android));
      if (!d.locationOn || !d.networkProvider) {
        out.append(el('p', { class: 'muted small' }, d.locationOn
          ? 'Google Location Accuracy is off, so indoor positioning can’t work.'
          : 'Location is switched off.'));
        out.append(el('button', {
          type: 'button', class: 'chip primary',
          onclick: async () => { await AtlasLocation.requestAccuracy(); run(); },
        }, d.locationOn ? 'Turn on location accuracy' : 'Turn on location'));
      }
    } else if (d && d.error) {
      line('Diagnostics', d.error);
    }
    for (const [label, precise] of [['Quick fix (Wi-Fi/masts)', false], ['Precise fix (GPS)', true]]) {
      const t0 = Date.now();
      try {
        const p = await AtlasLocation.getCurrent({ precise, timeout: precise ? 20000 : 10000, maximumAge: precise ? 0 : 120000 });
        line(label, `±${Math.round(p.coords.accuracy)} m in ${((Date.now() - t0) / 1000).toFixed(1)} s (${p.source || 'browser'})`);
      } catch (e) {
        line(label, `Failed: ${e.detail || e.code}`);
      }
    }
  };
  return el('div', { class: 'section' },
    el('h3', null, 'Location check'),
    el('p', { class: 'muted small' }, 'If Atlas can’t find you, run this and send the results. It only checks your phone. Nothing is sent anywhere.'),
    el('button', { type: 'button', class: 'chip', onclick: run }, 'Run location check'),
    out,
  );
}

// App only: talk to the OSM services directly, or through the user's own Atlas server.
function connectionSection() {
  const input = el('input', {
    type: 'url', class: 'text-input', placeholder: 'https://atlas.example.com', value: prefs.serverUrl || '',
    'aria-label': 'Atlas server address', inputmode: 'url', autocapitalize: 'off', spellcheck: 'false',
  });
  const status = el('p', { class: 'muted small' });
  const save = () => {
    const v = input.value.trim().replace(/\/$/, '');
    if (v && !/^https:\/\/[^\s/]+[^\s]*$/i.test(v)) {
      status.textContent = 'Use an https:// address.';
      return;
    }
    prefs.serverUrl = v;
    savePrefs();
    showSettings();
    toast(v ? 'Using your Atlas server' : 'Connecting directly');
  };
  return el('div', { class: 'section' },
    el('h3', null, 'Connection'),
    el('p', null, prefs.serverUrl
      ? 'Searches and directions go through your Atlas server.'
      : 'Searches and directions go directly to the OpenStreetMap services. Add your own Atlas server to hide your IP address from them.'),
    el('div', { class: 'field-row' }, input,
      el('button', { type: 'button', class: 'chip primary', onclick: save }, 'Save')),
    status,
  );
}

// The navigation position marker. Shapes are Atlas's own simple drawings, pointing up (north);
// the map rotates them to the direction of travel.
function markerElement(shape = prefs.marker, colour = prefs.markerColour) {
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const svg = svgEl('svg', { viewBox: '0 0 40 40', width: '40', height: '40', 'aria-hidden': 'true', class: 'marker-svg' });
  if (shape === 'dot') {
    svg.append(
      svgEl('path', { d: 'M20 2 27 12H13Z', fill: colour, stroke: '#fff', 'stroke-width': '2', 'stroke-linejoin': 'round' }),
      svgEl('circle', { cx: '20', cy: '22', r: '10', fill: colour, stroke: '#fff', 'stroke-width': '3' }),
    );
  } else if (shape === 'car') {
    svg.append(
      svgEl('rect', { x: '11', y: '4', width: '18', height: '32', rx: '7', fill: colour, stroke: '#fff', 'stroke-width': '2' }),
      svgEl('path', { d: 'M14 13q6-4 12 0v5H14Z', fill: 'rgba(255,255,255,.85)' }), // windscreen
      svgEl('path', { d: 'M14.5 29h11v2.5q-5.5 2-11 0Z', fill: 'rgba(255,255,255,.6)' }), // rear window
    );
  } else {
    svg.append(
      svgEl('circle', { cx: '20', cy: '20', r: '17', fill: colour, stroke: '#fff', 'stroke-width': '3' }),
      svgEl('path', { d: 'M20 9 12 27l8-4 8 4Z', fill: '#fff' }),
    );
  }
  return el('div', { class: 'nav-marker' }, svg);
}

// Checks a MapTiler key and reads the satellite tileset's details (tile address, size, zooms),
// so nothing about MapTiler's tiles is guessed. Throws an Error with a readable message.
async function connectMapTiler(rawKey) {
  const key = String(rawKey || '').trim();
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(key)) throw new Error('That doesn’t look like a MapTiler API key.');
  let res;
  try {
    res = await fetch(`https://api.maptiler.com/tiles/satellite-v4/tiles.json?key=${encodeURIComponent(key)}`, { cache: 'no-store' });
  } catch {
    throw new Error('Couldn’t reach MapTiler. Check your connection.');
  }
  if (res.status === 401 || res.status === 403) throw new Error('MapTiler didn’t accept this key.');
  if (!res.ok) throw new Error(`MapTiler returned an error (${res.status}).`);
  const info = await res.json();
  let tiles = (info.tiles || [])[0];
  if (!tiles || !/^https:\/\/[^\s]+\{z\}[^\s]*$/.test(tiles)) throw new Error('MapTiler sent an unexpected tile address.');
  if (!/[?&]key=/.test(tiles)) tiles += `${tiles.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
  const minzoom = Number.isFinite(info.minzoom) ? info.minzoom : 0;
  const maxzoom = Number.isFinite(info.maxzoom) ? info.maxzoom : 20;
  // Tile size isn't in TileJSON: measure one tile.
  let tileSize = 512;
  try {
    const z = Math.max(minzoom, 2);
    const blob = await fetch(tiles.replace('{z}', z).replace('{x}', 2).replace('{y}', 1)).then((r) => (r.ok ? r.blob() : Promise.reject()));
    const img = await createImageBitmap(blob);
    tileSize = img.width >= 512 ? 512 : 256;
  } catch { /* keep the default */ }
  return { key, tiles, tileSize, minzoom, maxzoom, styles: await findMapTilerStyles(key) };
}

// Which MapTiler map styles this key can use. Style requests are free on MapTiler's plans, and
// only styles that answer are offered in the Layers menu, so no style name is assumed to exist.
const MAPTILER_STYLES = {
  streets: ['streets-v4', 'streets-v2'],
  streetsDark: ['streets-v4-dark', 'streets-v2-dark'],
  outdoor: ['outdoor-v4', 'outdoor-v2'],
};
async function findMapTilerStyles(key) {
  const found = {};
  for (const [kind, ids] of Object.entries(MAPTILER_STYLES)) {
    for (const id of ids) {
      try {
        const r = await fetch(`https://api.maptiler.com/maps/${id}/style.json?key=${encodeURIComponent(key)}`, { cache: 'no-store' });
        if (r.ok) { found[kind] = id; break; }
      } catch { /* try the next one */ }
    }
  }
  return found;
}

function satelliteSection() {
  const status = el('p', { class: 'muted small' });
  const useNow = el('button', { type: 'button', class: 'chip', onclick: () => {
    prefs.layer = 'satellite'; savePrefs(); updateMapStyle(); sheet.close(); toast('Satellite view on');
  } }, 'Show satellite now');

  if (prefs.maptiler) {
    const styles = prefs.maptiler.styles || {};
    const extra = [styles.streets && 'Streets', styles.outdoor && 'Outdoor'].filter(Boolean);
    return el('div', { class: 'section' },
      el('h3', null, 'MapTiler'),
      el('p', null, `Your MapTiler key is connected: sharp satellite imagery${extra.length ? `, plus the ${extra.join(' and ')} map styles` : ''}. Choose them in the Layers menu.`),
      mapTilerDown ? el('p', { class: 'muted small' }, 'MapTiler isn’t answering right now (key problem or monthly limit), so Atlas is using the free map until you restart it.') : null,
      el('div', { class: 'actions' }, useNow,
        el('button', { type: 'button', class: 'chip', onclick: () => {
          prefs.maptiler = null;
          if (LAYERS[prefs.layer].maptiler) prefs.layer = 'standard';
          savePrefs(); updateMapStyle(); showSettings(); toast('MapTiler key removed', 'Satellite view now uses EOX imagery.');
        } }, 'Remove key')),
    );
  }

  const input = el('input', { type: 'text', class: 'text-input', placeholder: 'MapTiler API key', 'aria-label': 'MapTiler API key',
    autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const save = el('button', { type: 'button', class: 'chip primary', onclick: async () => {
    save.disabled = true;
    status.textContent = 'Checking the key with MapTiler…';
    try {
      prefs.maptiler = await connectMapTiler(input.value);
      savePrefs();
      updateMapStyle();
      showSettings();
      toast('MapTiler connected', 'Satellite view now uses sharp imagery.');
    } catch (e) {
      status.textContent = e.message;
      save.disabled = false;
    }
  } }, 'Connect');
  return el('div', { class: 'section' },
    el('h3', null, 'MapTiler (optional)'),
    el('p', null, 'Satellite view (in the Layers menu) uses free 10 m imagery from EOX: good for cities, coasts and countryside, blurry at street level.'),
    el('p', null, 'Connect your own free MapTiler key for sharp satellite imagery and MapTiler’s Streets and Outdoor (hills, contours, trails) map styles. MapTiler’s free plan is for personal, non-commercial use; if it stops answering, Atlas switches back to the free map.'),
    el('div', { class: 'field-row' }, input, save),
    status,
    el('p', null, el('a', { href: 'https://cloud.maptiler.com/account/keys/', target: '_blank', rel: 'noopener noreferrer' }, 'Get a free MapTiler key')),
    el('div', { class: 'actions' }, useNow),
  );
}

// Checks a HERE key with the traffic tile service's info endpoint and reads which styles and
// zoom levels it offers, so nothing about the service is guessed. Throws a readable Error.
async function connectHere(rawKey) {
  const key = String(rawKey || '').trim();
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(key)) throw new Error('That doesn’t look like a HERE API key.');
  let res;
  try {
    res = await fetch(`${HERE_TRAFFIC}/info?apiKey=${encodeURIComponent(key)}`, { cache: 'no-store' });
  } catch {
    // HERE's refusals carry no CORS header, so the browser reports them like a network error.
    throw new Error(await hereReachable()
      ? 'HERE didn’t accept this key. Check it’s an API key from the HERE platform.'
      : 'Couldn’t reach HERE. Check your connection.');
  }
  if (res.status === 401 || res.status === 403) throw new Error('HERE didn’t accept this key. Check it’s an API key from the HERE platform.');
  if (res.status === 429) throw new Error('HERE says this key has reached its limit.');
  if (!res.ok) throw new Error(`HERE returned an error (${res.status}).`);
  const text = await res.text();
  const styles = [...new Set(text.match(/explore\.[a-z.]+[a-z]/g) || [])];
  const max = /"max(?:imum)?_?zoom"\s*:\s*(\d+)/i.exec(text) || /"zoom[^"]*"\s*:\s*\{[^}]*"max"\s*:\s*(\d+)/i.exec(text);
  const maxzoom = max ? Math.min(20, Math.max(10, Number(max[1]))) : 17;
  return { key, styles, maxzoom };
}

function trafficSection() {
  const status = el('p', { class: 'muted small' });
  const coverage = 'Coverage depends on the country. In the UAE, HERE lists Dubai, Abu Dhabi and Sharjah.';
  if (prefs.here) {
    return el('div', { class: 'section', id: 'traffic-settings' },
      el('h3', null, 'Live traffic (experimental)'),
      el('p', null, 'Your HERE key is connected. Switch traffic on or off in the Layers menu or in Directions. Slow roads are yellow, queues red and closed roads black.'),
      el('p', { class: 'muted small' }, `Arrival times don’t include traffic: compare the route options yourself. ${coverage}`),
      el('p', { class: 'muted small' }, `This month: about ${Math.min(trafficUsage().tiles, TRAFFIC_MONTHLY_CAP).toLocaleString()} of ${TRAFFIC_MONTHLY_CAP.toLocaleString()} traffic tiles. Atlas pauses traffic at ${TRAFFIC_MONTHLY_CAP.toLocaleString()} so you stay within HERE’s free 30,000.`),
      trafficCapped() ? el('p', { class: 'muted small' }, 'Traffic is paused until next month.') : null,
      trafficDown ? el('p', { class: 'muted small' }, 'HERE isn’t answering right now (key problem or monthly limit), so traffic is off until you restart Atlas.') : null,
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'chip', 'aria-pressed': String(!!prefs.traffic), onclick: () => { setTraffic(!prefs.traffic); showTrafficSettings(); } },
          prefs.traffic ? 'Traffic on' : 'Traffic off'),
        el('button', { type: 'button', class: 'chip', onclick: () => {
          prefs.here = null; prefs.traffic = false; trafficDown = false;
          savePrefs(); updateTraffic(); showSettings(); toast('HERE key removed');
        } }, 'Remove key')),
    );
  }
  const input = el('input', { type: 'text', class: 'text-input', placeholder: 'HERE API key', 'aria-label': 'HERE API key',
    autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const save = el('button', { type: 'button', class: 'chip primary', onclick: async () => {
    save.disabled = true;
    status.textContent = 'Checking the key with HERE…';
    try {
      prefs.here = await connectHere(input.value);
      trafficDown = false;
      setTraffic(true);
      showTrafficSettings();
    } catch (e) {
      status.textContent = e.message;
      save.disabled = false;
    }
  } }, 'Connect');
  return el('div', { class: 'section', id: 'traffic-settings' },
    el('h3', null, 'Live traffic (optional, experimental)'),
    el('p', null, 'See slow and jammed roads on the map, including on each route option, using live traffic from HERE with your own free key.'),
    el('p', { class: 'muted small' }, `HERE’s free plan includes 30,000 traffic tiles a month (roughly a few dozen drives with traffic on), but HERE asks for billing details before it gives you a key. Atlas pauses traffic at 25,000 tiles a month so you stay within the free amount. Arrival times don’t include traffic. ${coverage}`),
    el('div', { class: 'field-row' }, input, save),
    status,
    el('p', null, el('a', { href: 'https://platform.here.com/sign-up', target: '_blank', rel: 'noopener noreferrer' }, 'Get a free HERE key'),
      ' (Access Manager → Register new app → Create API key)'),
  );
}

// Opens Settings at the live traffic section (from the Layers menu or Directions).
function showTrafficSettings() {
  closeLayers();
  showSettings();
  const s = document.getElementById('traffic-settings');
  if (s) s.scrollIntoView({ block: 'start' });
}

function markerSection() {
  const preview = el('div', { class: 'marker-preview' });
  const renderPreview = () => preview.replaceChildren(markerElement());
  renderPreview();
  const swatches = el('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Marker colour' });
  const renderSwatches = () => swatches.replaceChildren(...Object.entries(MARKER_COLOURS).map(([hex, name]) => el('button', {
    type: 'button', role: 'radio', class: 'swatch', style: `--swatch:${hex}`, 'aria-label': name, title: name,
    'aria-checked': String(prefs.markerColour === hex),
    onclick: () => { prefs.markerColour = hex; savePrefs(); renderSwatches(); renderPreview(); },
  })));
  renderSwatches();
  return el('div', { class: 'section' },
    el('h3', null, 'Navigation marker'),
    el('div', { class: 'marker-row' }, preview,
      radioGroup(MARKERS, prefs.marker, (m) => { prefs.marker = m; savePrefs(); renderPreview(); })),
    swatches,
  );
}

const SOURCE_URL = 'https://github.com/crustwastaken/atlas';

// Shows a bundled licence file (copied into the app at build time) as plain text.
function showLicenceText(title, url) {
  const pre = el('pre', { class: 'licence-text' }, 'Loading…');
  sheet.open('licence', title, el('div', null,
    el('button', { type: 'button', class: 'chip', onclick: () => { showSettings(); setTab('settings'); } }, '← Settings'),
    pre), 'full');
  fetch(url, { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.status))))
    .then((text) => { pre.textContent = text; })
    .catch(() => { pre.textContent = `Couldn’t open this file. It is also available at ${SOURCE_URL}`; });
}

function showSettings() {
  const content = el('div', null,
    el('div', { class: 'section' },
      el('h3', null, 'Appearance'),
      radioGroup(THEMES, prefs.theme, (t) => { prefs.theme = t; savePrefs(); applyTheme(); }),
    ),
    el('div', { class: 'section' },
      el('h3', null, 'Distance units'),
      radioGroup(UNITS, prefs.units, (u) => { prefs.units = u; savePrefs(); }),
    ),
    markerSection(),
    satelliteSection(),
    trafficSection(),
    el('div', { class: 'section' },
      el('h3', null, 'Location'),
      radioGroup({ on: 'Show my location when Atlas opens', off: 'Only when I tap the location button' },
        prefs.locateOnStart ? 'on' : 'off', (v) => { prefs.locateOnStart = v === 'on'; savePrefs(); }),
    ),
    routePrefsSection(),
    AtlasAPI.native ? updatesSection() : null,
    AtlasAPI.native ? connectionSection() : null,
    AtlasLocation.native ? locationCheckSection() : null,
    AtlasLinks.native ? linksSection() : null,
    privacySection(),
    el('div', { class: 'section' },
      el('h3', null, 'Your data'),
      el('button', {
        type: 'button', class: 'chip danger',
        onclick: () => {
          if (!confirm('Delete all saved places and settings from this device? This cannot be undone.')) return;
          saved = []; store.remove(SAVED_KEY); store.remove(PREFS_KEY);
          Object.assign(prefs, { theme: 'system', layer: 'standard', units: defaultUnits, mode: 'drive', voice: true, serverUrl: '',
            marker: 'arrow', markerColour: '#0b57d0', shortLinks: 'ask', maptiler: null, here: null, traffic: false,
            locateOnStart: true, lastView: null, updateCheck: true, avoid: { tolls: false, highways: false, ferries: false } });
          applyTheme();
          updateTraffic();
          toast('Saved places and settings deleted');
          showSettings(); setTab('settings');
        },
      }, 'Delete saved places and settings'),
    ),
    el('div', { class: 'section' },
      el('h3', null, 'About'),
      el('p', { class: 'muted' }, 'Map data © OpenStreetMap contributors. Tiles by OpenFreeMap. Rendering by MapLibre GL JS.'),
    ),
    el('div', { class: 'section' },
      el('h3', null, 'Open-source licences'),
      el('p', null, 'Atlas is free software: you can share and change it under the GNU General Public License v3.0 or later.'),
      el('p', null, el('a', { href: SOURCE_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Source code on GitHub')),
      el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'chip', onclick: () => showLicenceText('Atlas licence (GPL-3.0)', 'licenses/LICENSE.txt') }, 'Atlas licence'),
        el('button', { type: 'button', class: 'chip', onclick: () => showLicenceText('Third-party notices', 'licenses/THIRD_PARTY_NOTICES.txt') }, 'Third-party notices'),
      ),
    ),
  );
  sheet.open('settings', 'Settings', content, 'full');
}

// ---------- layers menu ----------
const layersBtn = $('#layers-btn');
const layersMenu = $('#layers-menu');
function openLayers() {
  const available = Object.fromEntries(Object.entries(LAYERS).filter(([id]) => layerAvailable(id)));
  layersMenu.replaceChildren(el('h3', null, 'Map style'),
    radioGroup(available, layerAvailable(prefs.layer) ? prefs.layer : 'standard',
      (l) => { prefs.layer = l; savePrefs(); updateMapStyle(); closeLayers(); }),
    el('h3', null, 'Traffic'),
    prefs.here
      ? el('button', { type: 'button', class: 'option', role: 'switch', 'aria-checked': String(!!prefs.traffic && !trafficDown),
        onclick: () => { setTraffic(!prefs.traffic); closeLayers(); } },
      el('span', { class: 'dot' }), el('span', null, 'Live traffic', el('small', null, trafficDown ? 'HERE isn’t answering right now' : 'Slow and jammed roads, from HERE')))
      : el('button', { type: 'button', class: 'option', onclick: showTrafficSettings },
        el('span', null, 'Set up live traffic', el('small', null, 'Needs your own free HERE key'))));
  layersMenu.hidden = false;
  layersBtn.setAttribute('aria-expanded', 'true');
  layersMenu.querySelector('[aria-checked="true"]').focus();
}
function closeLayers() {
  if (layersMenu.hidden) return;
  layersMenu.hidden = true;
  layersBtn.setAttribute('aria-expanded', 'false');
}
layersBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (layersMenu.hidden) openLayers(); else closeLayers();
});
document.addEventListener('click', (e) => {
  if (!layersMenu.hidden && !layersMenu.contains(e.target) && e.target !== layersBtn) closeLayers();
});

// ---------- search ----------
const search = {
  view: $('#search-view'), input: $('#search-input'), results: $('#search-results'),
  status: $('#search-status'), clearBtn: $('#search-clear'), label: $('#search-label'), bar: $('#search-bar'),
  timer: null, controller: null, lastQuery: '',

  open() {
    closeLayers();
    $('#search-note').textContent = AtlasAPI.connection().proxy
      ? 'Searches go through the Atlas server to Photon (OpenStreetMap data) and aren’t saved. Results near the map’s centre come first.'
      : 'Searches go directly to Photon (OpenStreetMap data), which sees your IP address. They aren’t saved. Results near the map’s centre come first.';
    this.view.hidden = false;
    this.input.focus();
    this.input.select();
  },
  close() {
    this.view.hidden = true;
    this.pickCallback = null;
    this.input.placeholder = 'Search for a place or address';
    clearTimeout(this.timer);
    if (this.controller) this.controller.abort();
    this.bar.focus();
  },
  setLabel(text) {
    this.label.textContent = text || 'Search here';
    this.bar.classList.toggle('has-value', !!text);
  },
  schedule() {
    const q = this.input.value.trim();
    this.clearBtn.hidden = !this.input.value;
    clearTimeout(this.timer);
    if (q.length < 3) {
      if (this.controller) this.controller.abort();
      this.lastQuery = '';
      this.results.replaceChildren();
      this.status.textContent = q.length ? 'Keep typing…' : '';
      return;
    }
    // Debounced to stay well within the public search server's fair-use limits.
    this.timer = setTimeout(() => this.run(q), 350);
  },
  async run(q) {
    if (q === this.lastQuery) return;
    this.lastQuery = q;
    if (this.controller) this.controller.abort();
    const controller = this.controller = new AbortController();
    const c = map.getCenter();
    const lat = c.lat.toFixed(2); const lon = c.lng.toFixed(2);
    // Distances are measured on the phone from your position (if location is on) or the map
    // centre; your exact position is never sent with the search.
    const origin = lastUserPos || [c.lng, c.lat];
    this.status.textContent = 'Searching…';
    try {
      const signal = controller.signal;
      const found = new Map();
      const add = (data) => (data.results || []).forEach((r) => { if (!found.has(r.osm)) found.set(r.osm, r); });
      const live = () => controller === this.controller;
      const category = AtlasGeo.categoryFor(q);
      const variant = category ? null : AtlasGeo.spellingVariant(q);
      const score = (r) => Math.max(AtlasGeo.matchScore(r.name, q), variant ? AtlasGeo.matchScore(r.name, variant) : 0);
      if (category) {
        // A kind of place ("park", "petrol"): that kind of place, nearby.
        add(await AtlasAPI.search({ q: category.q, lat, lon, near: true, tag: category.tag }, signal));
      } else {
        // A name: nearby first (about ±25 km), plus another spelling for Arabic names
        // ("Al Jadah" -> "Aljada"); search further afield only if little turns up nearby.
        add(await AtlasAPI.search({ q, lat, lon, near: true }, signal));
        if (variant && live()) add(await AtlasAPI.search({ q: variant, lat, lon, near: true }, signal));
        // Look further afield when nothing nearby really matches the name (e.g. "Dubai Mall"
        // searched from Ajman, ~30 km away) or there's little nearby at all.
        const exact = () => [...found.values()].filter((r) => score(r) >= 2).length;
        if ((found.size < 4 || exact() === 0) && live()) add(await AtlasAPI.search({ q, lat, lon }, signal));
        if (variant && exact() === 0 && live()) add(await AtlasAPI.search({ q: variant, lat, lon }, signal));
      }
      if (!live()) return; // a newer search started
      // Best name matches first (the words typed, in order; then all the words), and within each
      // group the nearest first. A kind-of-place search is simply nearest first.
      const items = [...found.values()]
        .map((r) => ({ ...r, metres: distanceMetres(origin, [r.lng, r.lat]), score: category ? 3 : score(r) }))
        .sort((a, b) => (b.score - a.score) || (a.metres - b.metres))
        .slice(0, 12);
      this.render(items, q);
    } catch (e) {
      if (e.name === 'AbortError' || controller !== this.controller) return;
      this.lastQuery = '';
      this.results.replaceChildren();
      this.status.textContent = e.status === 429 || e.status === 503
        ? 'The search server is busy. Try again in a moment.'
        : 'Search isn’t available right now. Check your connection.';
    }
  },
  render(items, q) {
    this.status.textContent = items.length ? '' : `No results for “${q}”. Try another spelling.`;
    const c = map.getCenter();
    const missing = el('li', { class: 'search-missing' },
      el('a', { href: `https://www.openstreetmap.org/note/new#map=16/${c.lat.toFixed(5)}/${c.lng.toFixed(5)}`, target: '_blank', rel: 'noopener noreferrer' },
        'Place missing? Tell OpenStreetMap so it can be added'));
    this.results.replaceChildren(...items.map((p) => el('li', null,
      el('button', { type: 'button', onclick: () => this.choose(p) },
        el('strong', null, highlight(p.name, q)),
        el('small', null, [shortDistance(p.metres), p.category, p.address].filter(Boolean).join(' · '))),
    )), ...(items.length < 4 ? [missing] : []));
  },
  // Pick mode: the next chosen result goes to `callback` instead of opening a place card.
  pick(callback, placeholder) {
    this.pickCallback = callback;
    this.input.placeholder = placeholder || 'Search for a place or address';
    this.input.value = '';
    this.lastQuery = '';
    this.results.replaceChildren();
    this.status.textContent = '';
    this.clearBtn.hidden = true;
    this.open();
  },
  choose(p) {
    const cb = this.pickCallback;
    this.close();
    if (cb) return cb(p);
    map.jumpTo({ center: [p.lng, p.lat], zoom: Math.max(map.getZoom(), 16) });
    showPlace({ id: `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`, osm: p.osm, name: p.name,
      category: p.category, address: p.address, lng: p.lng, lat: p.lat });
    this.setLabel(p.name); // after showPlace, whose cleanup of the previous card resets the label
  },
};

// Your last known position from the location button or startup location ([lng, lat]); kept in
// memory only, never stored or sent. Used to sort search results by distance.
let lastUserPos = null;

function distanceMetres(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad; const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
// "350 m", "2.4 km", "0.3 mi", "12 mi"
function shortDistance(m) {
  if (!Number.isFinite(m)) return null;
  if (prefs.units === 'mi') {
    const mi = m / 1609.344;
    return mi < 0.1 ? `${Math.round(m / 0.9144 / 10) * 10} yd` : `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
  }
  return m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${m < 10000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km`;
}

// Bold the part of a name that matches the query (text nodes only, no HTML injection).
function highlight(name, q) {
  const i = name.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return name;
  const frag = document.createDocumentFragment();
  frag.append(name.slice(0, i), el('mark', null, name.slice(i, i + q.length)), name.slice(i + q.length));
  return frag;
}

search.bar.addEventListener('click', () => search.open());
search.input.addEventListener('input', () => search.schedule());
search.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const q = search.input.value.trim();
    if (q.length >= 2) { clearTimeout(search.timer); search.run(q); }
  } else if (e.key === 'ArrowDown') {
    const first = search.results.querySelector('button');
    if (first) { e.preventDefault(); first.focus(); }
  }
});
search.results.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const buttons = [...search.results.querySelectorAll('li > button:first-child')];
  const i = buttons.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  if (e.key === 'ArrowUp' && i === 0) search.input.focus();
  else (buttons[i + (e.key === 'ArrowDown' ? 1 : -1)] || buttons[i]).focus();
});
$('#search-back').addEventListener('click', () => search.close());
search.clearBtn.addEventListener('click', () => {
  search.input.value = '';
  search.schedule();
  search.input.focus();
});

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.body.dataset.nav) return;
  if (!search.view.hidden) search.close();
  else if (!layersMenu.hidden) { closeLayers(); layersBtn.focus(); } else if (sheet.state !== 'closed') sheet.close();
});

// ---------- location ----------
function setupLocation() {
  if (!AtlasLocation.available()) return;
  const btn = $('#locate');
  btn.hidden = false;

  let stopWatch = null;
  let marker = null;
  let centredOnce = false;
  let warnedApprox = false;
  let warnedSlow = false;

  function stop() {
    if (stopWatch) stopWatch();
    stopWatch = null;
    if (marker) { marker.remove(); marker = null; }
    btn.setAttribute('aria-pressed', 'false');
  }

  btn.addEventListener('click', () => {
    if (stopWatch) return stop();
    start();
  });
  // Setting: show your location as soon as Atlas opens (on by default).
  if (prefs.locateOnStart) start();

  function start() {
    btn.setAttribute('aria-pressed', 'true');
    centredOnce = false;
    warnedApprox = false;
    warnedSlow = false;
    toast('Finding your location…', null, 2500);
    // Android asks for permission the first time this runs.
    stopWatch = AtlasLocation.watch((pos) => {
      const lngLat = [pos.coords.longitude, pos.coords.latitude];
      const acc = pos.coords.accuracy;
      lastUserPos = lngLat;
      if (!marker) marker = new maplibregl.Marker({ element: el('div', { class: 'me' }) }).setLngLat(lngLat).addTo(map);
      else marker.setLngLat(lngLat);
      marker.getElement().classList.toggle('approx', acc > 100);
      if (!centredOnce) {
        centredOnce = true;
        toastEl.hidden = true;
        map.flyTo({ center: lngLat, zoom: Math.max(map.getZoom(), acc > 500 ? 13 : 16) });
      }
      if (acc > 100 && !warnedApprox) {
        warnedApprox = true;
        toast(`Approximate location (±${Math.round(acc)} m)`,
          'Based on Wi-Fi and mobile masts. It sharpens when GPS gets a fix, usually outdoors.', 5000);
      }
    }, (err) => {
      const detail = err.detail ? ` (${err.detail})` : '';
      if (err.code === 3 || err.code === 'accuracy') { // keep waiting: GPS may still get a fix
        if (!warnedSlow) {
          warnedSlow = true;
          toast('Still looking for you…', locationErrorText(err.code) + (err.code === 3 ? detail : ''), 9000);
        }
        return;
      }
      stop();
      toast('Location unavailable', locationErrorText(err.code) + detail, 9000);
    });
  }
}

// ---------- opening links (geo:, Google Maps links, Share → Atlas) ----------
// The native side (AtlasLinksPlugin.java) delivers links; public/links.js parses them.
// In a browser, /?link=<url> opens a link the same way (handy for testing and sharing).
const AtlasLinks = (() => {
  const cap = window.Capacitor;
  const P = AtlasAPI.native && cap && cap.registerPlugin ? cap.registerPlugin('AtlasLinks') : null;

  function start() {
    const go = (link) => whenMapReady(() => open(link));
    if (P) {
      P.addListener('link', go);
      P.takePending().then((r) => { if (r && r.link) go(r.link); }).catch(() => {});
    } else {
      const url = new URLSearchParams(location.search).get('link');
      if (url) go({ kind: 'view', url });
    }
  }
  function whenMapReady(fn) {
    if (mapReady) fn(); else map.once('load', fn);
  }

  async function open(link) {
    if (document.body.dataset.nav) { toast('Finish navigation first', 'End guidance, then open the link again.', 5000); return; }
    const input = link.kind === 'share' ? link.text : link.url;
    let parsed = AtlasLinkParser.parse(input, link.subject);
    if (parsed && parsed.type === 'short') {
      const label = parsed.label;
      const full = await expandShort(parsed.url);
      if (!full) return;
      parsed = AtlasLinkParser.parse(full);
      if (parsed && label && parsed.type === 'place' && !parsed.name) parsed.name = label;
      if (!parsed && label) parsed = { type: 'query', query: label, near: null }; // fall back to the shared name
    }
    if (!parsed) { toast('Atlas couldn’t read this link', 'It doesn’t contain a place or route Atlas understands.', 5000); return; }
    search.close();
    if (parsed.type === 'place') return openPoint(parsed.lat, parsed.lng, parsed.name);
    if (parsed.type === 'query') return openQuery(parsed.query, parsed.near);
    if (parsed.type === 'directions') return openRoute(parsed.to, parsed.mode);
  }

  function openPoint(lat, lng, name) {
    map.jumpTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 16) });
    showPlace({ id: `${lng.toFixed(6)},${lat.toFixed(6)}`, osm: null, dropped: true, fixedName: !!name,
      name: name || 'Shared location', category: 'Shared location', lng, lat });
  }

  function openQuery(query, near) {
    if (near) map.jumpTo({ center: [near.lng, near.lat], zoom: Math.max(map.getZoom(), 13) });
    search.open();
    search.input.value = query;
    search.schedule();
    search.run(query);
  }

  async function openRoute(to, mode) {
    if (mode && mode !== prefs.mode) { prefs.mode = mode; savePrefs(); }
    if (to && to.lat !== undefined) return openDirections({ name: to.name || 'Shared location', lng: to.lng, lat: to.lat });
    // A destination given by name: use the best search match near the map centre.
    try {
      const c = map.getCenter();
      const data = await AtlasAPI.search({ q: to.query, lat: c.lat.toFixed(2), lon: c.lng.toFixed(2) });
      const best = (data.results || [])[0];
      if (best) return openDirections(best);
    } catch { /* fall through to search */ }
    toast('Choose your destination', `Atlas couldn’t pin down “${to.query}”.`, 5000);
    openQuery(to.query, null);
  }

  // Google short links don't contain the place: Google has to be asked where they point.
  async function expandShort(url) {
    if (!P) { toast('Short links need the app', 'Open this link in the Atlas Android app.', 5000); return null; }
    if (prefs.shortLinks !== 'always') {
      const choice = await askShortLink();
      if (choice === 'cancel') return null;
      if (choice === 'always') { prefs.shortLinks = 'always'; savePrefs(); }
    }
    toast('Opening link…', null, 3000);
    try {
      const r = await P.expandShortLink({ url });
      return r.url;
    } catch (e) {
      toast('Couldn’t open the short link', (e && e.message) || 'Check your connection and try again.', 6000);
      return null;
    }
  }

  function askShortLink() {
    return new Promise((resolve) => {
      let answered = false;
      const answer = (v) => { if (answered) return; answered = true; resolve(v); if (v !== 'cancel') sheet.close(); };
      sheet.open('link', 'Open a Google short link?', el('div', null,
        el('p', null, 'This is a short link (maps.app.goo.gl). It doesn’t say which place it is, so Atlas has to ask Google where it points.'),
        el('p', { class: 'muted' }, 'Google will see that request and your IP address. Atlas only asks Google for the redirect; it doesn’t open Google Maps or send anything else.'),
        el('div', { class: 'actions' },
          el('button', { type: 'button', class: 'chip primary', onclick: () => answer('once') }, 'Open it'),
          el('button', { type: 'button', class: 'chip', onclick: () => answer('always') }, 'Always open short links'),
          el('button', { type: 'button', class: 'chip', onclick: () => { answer('cancel'); sheet.close(); } }, 'Cancel'),
        ),
      ), 'peek', () => answer('cancel'));
    });
  }

  return { native: !!P, start, open, openLinkSettings: () => (P ? P.openLinkSettings() : Promise.resolve()) };
})();

// Settings → Opening links (app only).
function linksSection() {
  return el('div', { class: 'section' },
    el('h3', null, 'Opening links'),
    el('p', null, 'To open a place from Google Maps, tap Share in Google Maps and choose Atlas. Map links from other apps (geo: links) can open in Atlas too.'),
    el('p', null, 'To open Google Maps web links straight in Atlas, turn on its supported links in Android’s “Open by default” settings.'),
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'chip', onclick: () => AtlasLinks.openLinkSettings() }, 'Open by default settings')),
    el('p', { class: 'muted small' }, prefs.shortLinks === 'always'
      ? 'Google short links (maps.app.goo.gl) open without asking. Atlas asks Google where each one points.'
      : 'Atlas asks before opening Google short links (maps.app.goo.gl), because Google has to be asked where they point.'),
    prefs.shortLinks === 'always' ? el('button', {
      type: 'button', class: 'chip',
      onclick: () => { prefs.shortLinks = 'ask'; savePrefs(); showSettings(); toast('Atlas will ask before opening short links'); },
    }, 'Ask before opening short links') : null,
  );
}

// ---------- update check (Android app) ----------
// Once a day, asks GitHub for the latest release and offers it if it's newer. Off in Settings.
const RELEASES_URL = 'https://github.com/crustwastaken/atlas/releases/latest';
const UPDATE_KEY = 'atlas.updatecheck.v1';
function isNewer(a, b) { // "0.7.1" > "0.7.0"
  const pa = String(a).split(/[.-]/).map(Number); const pb = String(b).split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
// Keys connected before v0.8 only checked satellite: look up which map styles they can use.
async function upgradeMapTilerKey() {
  const mt = prefs.maptiler;
  if (!mt || mt.styles) return;
  const key = mt.key || (/[?&]key=([^&]+)/.exec(mt.tiles || '') || [])[1];
  if (!key) return;
  prefs.maptiler = { ...mt, key: decodeURIComponent(key), styles: await findMapTilerStyles(decodeURIComponent(key)) };
  savePrefs();
}

async function checkForUpdate({ manual = false } = {}) {
  if (!manual && (!AtlasAPI.native || !prefs.updateCheck)) return;
  let state = store.get(UPDATE_KEY, {});
  const fresh = state.at && Date.now() - state.at < 20 * 3600 * 1000;
  if (manual || !fresh) {
    try {
      const res = await fetch('https://api.github.com/repos/crustwastaken/atlas/releases/latest',
        { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      const rel = await res.json();
      const url = typeof rel.html_url === 'string' && rel.html_url.startsWith('https://github.com/crustwastaken/atlas/') ? rel.html_url : RELEASES_URL;
      state = { ...state, at: Date.now(), latest: String(rel.tag_name || '').replace(/^v/, ''), url };
      store.set(UPDATE_KEY, state);
    } catch {
      if (manual) toast('Couldn’t check for updates', 'Check your connection and try again.', 5000);
      return;
    }
  }
  if (state.latest && isNewer(state.latest, APP_VERSION) && (manual || state.skipped !== state.latest)) offerUpdate(state);
  else if (manual) toast('Atlas is up to date', `You have version ${APP_VERSION}.`, 4000);
}
function offerUpdate(state) {
  if (document.body.dataset.nav || (sheet.state !== 'closed' && sheet.panel !== 'settings')) return; // never interrupt
  sheet.open('update', `Atlas ${state.latest} is available`, el('div', null,
    el('p', { class: 'subtitle' }, `You have ${APP_VERSION}. Download the new version and open it to update. Your saved places are kept.`),
    el('div', { class: 'actions' },
      el('a', { class: 'chip primary', href: state.url, target: '_blank', rel: 'noopener noreferrer', onclick: () => sheet.close() }, 'Download'),
      el('button', { type: 'button', class: 'chip', onclick: () => sheet.close() }, 'Not now'),
      el('button', { type: 'button', class: 'chip', onclick: () => { store.set(UPDATE_KEY, { ...store.get(UPDATE_KEY, {}), skipped: state.latest }); sheet.close(); } }, 'Skip this version'),
    ),
  ), 'peek');
}
function updatesSection() {
  return el('div', { class: 'section' },
    el('h3', null, 'Updates'),
    el('p', { class: 'muted' }, `Version ${APP_VERSION}`),
    radioGroup({ on: 'Tell me when a new version is available', off: 'Don’t check for updates' },
      prefs.updateCheck ? 'on' : 'off', (v) => { prefs.updateCheck = v === 'on'; savePrefs(); }),
    el('div', { class: 'actions' },
      el('button', { type: 'button', class: 'chip', onclick: () => checkForUpdate({ manual: true }) }, 'Check now')),
  );
}

// ---------- route preferences ----------
const AVOID = { tolls: 'Avoid tolls', highways: 'Avoid motorways', ferries: 'Avoid ferries' };
function routePrefsSection() {
  const box = el('div', { class: 'toggles' });
  const render = () => box.replaceChildren(...Object.entries(AVOID).map(([key, label]) => el('button', {
    type: 'button', role: 'switch', class: 'option', 'aria-checked': String(!!prefs.avoid[key]),
    onclick: () => { prefs.avoid = { ...prefs.avoid, [key]: !prefs.avoid[key] }; savePrefs(); render(); },
  }, el('span', { class: 'check' }), el('span', null, label))));
  render();
  return el('div', { class: 'section' },
    el('h3', null, 'Route preferences'),
    el('p', { class: 'muted small' }, 'Used for driving directions. You can change them for one trip with Options in the route planner.'),
    box,
  );
}

// ---------- start ----------
darkQuery.addEventListener('change', () => { if (prefs.theme === 'system') applyTheme(); });

if (typeof maplibregl === 'undefined') {
  toast('Map library missing', 'Run "npm.cmd install" in the Atlas folder, then restart the server.', 60000);
} else {
  initMap();
  applyTheme();
  setupLocation();
  AtlasLinks.start();
  setTimeout(() => checkForUpdate(), 5000);
  upgradeMapTilerKey();
}
