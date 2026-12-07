// Atlas — Phase 4: directions, route preview and live turn-by-turn guidance.
// Loaded after app.js and uses its globals (map, sheet, el, icon, toast, search, prefs, setPin...).
// Routes come from Valhalla (OpenStreetMap data) through the Atlas server. Nothing here is stored.
'use strict';

const MODES = { drive: 'Drive', cycle: 'Cycle', walk: 'Walk' };
const ROUTE_SOURCE = 'atlas-route';
const ROUTE_LAYERS = ['atlas-route-alt', 'atlas-route-casing', 'atlas-route-line'];
const NAV_LANG = navigator.language === 'en-US' ? 'en-US' : 'en-GB';

// ---------- device services: native plugins in the Android app, web APIs elsewhere ----------
const device = (() => {
  const cap = window.Capacitor;
  const native = AtlasAPI.native && cap && cap.registerPlugin;
  const BG = native ? cap.registerPlugin('BackgroundGeolocation') : null;
  const KeepAwake = native ? cap.registerPlugin('KeepAwake') : null;
  const TTS = native ? cap.registerPlugin('TextToSpeech') : null;
  let wakeLock = null;

  return {
    // Calls onPos with a Geolocation-like position. Returns a stop() function.
    watch(onPos, onErr, title) {
      if (BG) {
        let id = null; let stopped = false;
        BG.addWatcher({
          backgroundTitle: 'Atlas is navigating',
          backgroundMessage: title ? `Guiding you to ${title}. Tap to return to Atlas.` : 'Tap to return to Atlas.',
          requestPermissions: true, stale: false, distanceFilter: 0,
        }, (loc, err) => {
          if (err) return onErr({ code: err.code === 'NOT_AUTHORIZED' ? 1 : 2 });
          if (!loc) return;
          onPos({ coords: { latitude: loc.latitude, longitude: loc.longitude, accuracy: loc.accuracy,
            heading: loc.bearing, speed: loc.speed }, timestamp: loc.time || Date.now() });
        }).then((watcherId) => {
          id = watcherId;
          if (stopped) BG.removeWatcher({ id });
        }, () => onErr({ code: 2 }));
        return () => { stopped = true; if (id) BG.removeWatcher({ id }).catch(() => {}); };
      }
      const wid = navigator.geolocation.watchPosition(onPos, onErr, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
      return () => navigator.geolocation.clearWatch(wid);
    },
    speak(text, lang) {
      if (TTS) {
        TTS.stop().catch(() => {}).then(() => TTS.speak({ text, lang, rate: 1.0, pitch: 1.0, volume: 1.0, category: 'playback' }))
          .catch(() => {});
        return;
      }
      if (!('speechSynthesis' in window)) return;
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang;
      speechSynthesis.speak(u);
    },
    stopSpeaking() {
      if (TTS) TTS.stop().catch(() => {});
      else if ('speechSynthesis' in window) speechSynthesis.cancel();
    },
    async keepAwake() {
      if (KeepAwake) { KeepAwake.keepAwake().catch(() => {}); return; }
      try {
        if ('wakeLock' in navigator) {
          wakeLock = await navigator.wakeLock.request('screen');
          wakeLock.addEventListener('release', () => { wakeLock = null; });
        }
      } catch { /* not allowed or unsupported; guidance still works while the screen is on */ }
    },
    allowSleep() {
      if (KeepAwake) { KeepAwake.allowSleep().catch(() => {}); return; }
      if (wakeLock) wakeLock.release().catch(() => {});
      wakeLock = null;
    },
    needsWakeRefresh() { return !KeepAwake && !wakeLock; },
  };
})();

const dir = {
  dest: null,      // { name, lng, lat }
  origin: null,    // { name, lng, lat, isMe }
  routes: [],
  units: 'km',
  selected: 0,
  status: '',
  controller: null,
  body: null,      // container inside the sheet
  stepsOpen: false,
  originMarker: null,
};

// ---------- formatting ----------
function fmtDuration(s) {
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60); const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
function fmtDistance(m) {
  if (prefs.units === 'mi') {
    const yd = m / 0.9144;
    if (yd < 300) return `${Math.max(10, Math.round(yd / 10) * 10)} yd`;
    const mi = m / 1609.344;
    return `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
  }
  if (m < 1000) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  const km = m / 1000;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}
function fmtClock(date) {
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// Icon for a maneuver: an arrow at the turn angle, a flag on arrival, or a roundabout with its exit.
function maneuverIcon(m) {
  const spec = (m && m.icon) || { kind: 'arrow', angle: 0 };
  if (spec.kind === 'flag') return icon('flag');
  if (spec.kind === 'roundabout') {
    const wrap = el('span', { class: 'rb-icon' }, icon('roundabout'));
    if (spec.exit) wrap.append(el('b', null, String(spec.exit)));
    return wrap;
  }
  const svg = icon('arrow');
  if (spec.angle) svg.style.transform = `rotate(${spec.angle}deg)`;
  return svg;
}

// One lane of the lane strip: an arrow for the direction it's used for (or its first direction).
const LANE_ANGLES = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: 180,
  'sharp left': -135, left: -90, 'slight left': -45, none: 0 };
function laneIcon(lane) {
  const dir = lane.use || lane.dirs[0] || 'straight';
  const svg = icon('arrow');
  const angle = LANE_ANGLES[dir] || 0;
  if (angle) svg.style.transform = `rotate(${angle}deg)`;
  return el('span', { class: `lane${lane.active ? ' on' : ''}`, title: lane.dirs.join(' / ') }, svg);
}

// ---------- English street names from the map's own data ----------
// The routing service only has the main OpenStreetMap name, which in the UAE is Arabic. The map
// tiles already loaded carry name:en, so known names in instructions are swapped for English
// (nothing extra is downloaded or sent). Arabic phones keep the Arabic names.
const streetNames = (() => {
  const wanted = !/^ar/i.test(navigator.language || '');
  const arabic = /[؀-ۿ]/;
  const dict = new Map();
  let keys = [];
  let last = 0;
  function harvest() {
    if (!wanted || !map || Date.now() - last < 2000) return;
    last = Date.now();
    const sources = map.getStyle().sources;
    const src = Object.keys(sources).find((s) => sources[s].type === 'vector');
    if (!src) return;
    let added = false;
    for (const f of map.querySourceFeatures(src, { sourceLayer: 'transportation_name' })) {
      const p = f.properties;
      const en = p['name:en'] || p['name:latin'];
      if (p.name && en && arabic.test(p.name) && !arabic.test(en) && !dict.has(p.name)) { dict.set(p.name, en); added = true; }
    }
    if (added) keys = [...dict.keys()].sort((a, b) => b.length - a.length); // longest first
  }
  function tr(text) {
    if (!wanted || !text || !arabic.test(text)) return text;
    let out = text;
    for (const k of keys) if (out.includes(k)) out = out.split(k).join(dict.get(k));
    // Signs often list both scripts ("Sharjah/الشارقة", "Sharjah, الشارقة"): keep the Latin ones.
    out = out.replace(/[^.,]*\/[^.,]*/g, (seg) => {
      const parts = seg.split('/');
      const latin = parts.filter((x) => !arabic.test(x));
      return latin.length && latin.length < parts.length ? latin.join('/') : seg;
    });
    out = out.replace(/,\s*[؀-ۿ][؀-ۿ\s\d-]*(?=[.,]|$)/g, '');
    return out;
  }
  if (map) map.on('idle', harvest);
  return { harvest, tr };
})();
const tr = (text) => streetNames.tr(text);

// ---------- geometry ----------
const R = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
function haversine(a, b) {
  const dLat = toRad(b[1] - a[1]); const dLng = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1]));
  const x = Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) - Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
function cumulative(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
  return cum;
}
// Closest point on the route to `p`, searching segments from `fromIndex` up to `lookAhead` metres
// further on, so a route that loops back near itself can't make us jump far ahead.
function snapToRoute(coords, cum, p, fromIndex, lookAhead = Infinity) {
  const kx = Math.cos(toRad(p[1])) * 111320; const ky = 110540;
  const start = Math.max(0, fromIndex);
  const limit = cum[start] + lookAhead;
  let best = null;
  for (let i = start; i < coords.length - 1 && cum[i] <= limit; i++) {
    const a = coords[i]; const b = coords[i + 1];
    const ax = (a[0] - p[0]) * kx; const ay = (a[1] - p[1]) * ky;
    const bx = (b[0] - p[0]) * kx; const by = (b[1] - p[1]) * ky;
    const dx = bx - ax; const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
    const cx = ax + t * dx; const cy = ay + t * dy;
    const d = Math.hypot(cx, cy);
    if (!best || d < best.dist) {
      best = { index: i, dist: d, point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], along: cum[i] + t * (cum[i + 1] - cum[i]) };
    }
  }
  return best;
}

// ---------- map drawing ----------
// Route features, by `kind`: 'alt' (other route options), 'todo' (the route still ahead),
// 'done' (the part already travelled during guidance, grey) and 'start' (the journey's start).
function routeData() {
  const features = [];
  const line = (kind, coords, i) => {
    if (coords.length >= 2) features.push({ type: 'Feature', properties: { kind, i }, geometry: { type: 'LineString', coordinates: coords } });
  };
  dir.routes.forEach((r, i) => {
    if (i !== dir.selected) return line('alt', r.coords, i);
    const prog = nav.active && nav.route === r ? nav.progress : null;
    if (!prog) return line('todo', r.coords, i);
    // Split the route at the matched position: behind it is travelled, ahead is still to go.
    line('todo', [prog.point, ...r.coords.slice(prog.index + 1)], i);
    line('done', [...nav.trail, ...r.coords.slice(0, prog.index + 1), prog.point], i);
  });
  if (nav.active && !nav.progress && nav.trail.length >= 2) line('done', nav.trail, dir.selected);
  if (nav.active && nav.start) {
    features.push({ type: 'Feature', properties: { kind: 'start' }, geometry: { type: 'Point', coordinates: nav.start } });
  }
  return { type: 'FeatureCollection', features };
}
// Note: map.isStyleLoaded() is also false while tiles load, so it can't gate this.
// addSource throws only if the style itself isn't ready; then retry once it is.
function drawRoutes() {
  if (!map) return;
  const src = map.getSource(ROUTE_SOURCE);
  if (src) { src.setData(routeData()); return; }
  if (!dir.routes.length) return;
  try {
    map.addSource(ROUTE_SOURCE, { type: 'geojson', data: routeData() });
  } catch {
    map.once('style.load', drawRoutes);
    return;
  }
  const before = routeBeforeId();
  const line = { 'line-cap': 'round', 'line-join': 'round' };
  const kind = (k) => ['==', ['get', 'kind'], k];
  map.addLayer({ id: 'atlas-route-alt', type: 'line', source: ROUTE_SOURCE, layout: line, filter: kind('alt'),
    paint: { 'line-color': '#8e9aaf', 'line-width': 7, 'line-opacity': 0.85 } }, before);
  // Travelled part (during guidance): grey, under the blue so the join is clean.
  map.addLayer({ id: 'atlas-route-done-casing', type: 'line', source: ROUTE_SOURCE, layout: line, filter: kind('done'),
    paint: { 'line-color': '#6b7280', 'line-width': 11 } }, before);
  map.addLayer({ id: 'atlas-route-done', type: 'line', source: ROUTE_SOURCE, layout: line, filter: kind('done'),
    paint: { 'line-color': '#a8aeb8', 'line-width': 7 } }, before);
  map.addLayer({ id: 'atlas-route-casing', type: 'line', source: ROUTE_SOURCE, layout: line, filter: kind('todo'),
    paint: { 'line-color': '#0b57d0', 'line-width': 11 } }, before);
  map.addLayer({ id: 'atlas-route-line', type: 'line', source: ROUTE_SOURCE, layout: line, filter: kind('todo'),
    paint: { 'line-color': '#4c8dff', 'line-width': 7 } }, before);
  // Journey start: a small, subtle dot that stays for the whole trip.
  map.addLayer({ id: 'atlas-route-start', type: 'circle', source: ROUTE_SOURCE, filter: kind('start'),
    paint: { 'circle-radius': 5, 'circle-color': '#ffffff', 'circle-stroke-color': '#5f6368', 'circle-stroke-width': 2.5 } }, before);
}

// The route goes above every road, building and area layer, and below the labels drawn after
// them. Styles order their layers differently: in "dark" the first label (water names) comes
// before the roads, so "just below the first label" would hide the route under the roads.
// Live traffic (app.js) sits just above the routes, so jams show on each route option.
function routeBeforeId() {
  return map.getLayer('atlas-traffic') ? 'atlas-traffic' : labelBeforeId();
}
if (typeof map !== 'undefined' && map) {
  // A style change removes custom layers; put the route back.
  map.on('style.load', () => { if (dir.routes.length) drawRoutes(); });
}

function fitRoutes() {
  const coords = dir.routes.flatMap((r) => r.coords);
  if (!coords.length) return;
  const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
  const wide = wideQuery.matches;
  map.fitBounds(bounds, {
    padding: wide ? { top: 80, bottom: 60, left: 450, right: 80 } : { top: 90, bottom: 420, left: 40, right: 40 },
    maxZoom: 17, duration: 600,
  });
}

// Called from app.js before place lookup. Returns true when the click was used.
function onMapClickForRoutes(e) {
  if (nav.active) return true;
  if (!dir.routes.length || !map.getLayer('atlas-route-alt')) return false;
  const box = [[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]];
  const hit = map.queryRenderedFeatures(box, { layers: ['atlas-route-alt'] })[0];
  if (!hit) return false;
  selectRoute(hit.properties.i);
  return true;
}

function selectRoute(i) {
  dir.selected = i;
  drawRoutes();
  renderDirections();
}

// ---------- planning ----------
const locateOnce = () => AtlasLocation.getBest({ timeout: 20000 });

function openDirections(place) {
  dir.dest = { name: place.name, lng: place.lng, lat: place.lat };
  dir.origin = null;
  dir.routes = [];
  dir.selected = 0;
  dir.stepsOpen = false;
  dir.avoid = { ...prefs.avoid }; // this trip's options start from the defaults in Settings
  dir.optionsOpen = false;
  dir.body = el('div', { class: 'directions' });
  document.documentElement.style.setProperty('--peek', '320px');
  sheet.open('route', `To ${place.name}`, dir.body, 'peek', clearDirections);
  setPin(dir.dest);
  useMyLocation();
}

// keepRoute: leave the current route on the map until the new one arrives (used after
// navigation ends), so a slow or failed re-plan doesn't leave the map empty.
function useMyLocation(keepRoute = false) {
  dir.status = 'Finding your location…';
  renderDirections();
  locateOnce().then((pos) => {
    if (!dir.body) return;
    dir.origin = { name: 'Your location', lng: pos.coords.longitude, lat: pos.coords.latitude, isMe: true };
    fetchRoutes(keepRoute);
  }, (err) => {
    if (!dir.body) return;
    dir.status = `${locationErrorText(err && err.code)} Or choose a starting point instead.${err && err.detail ? ` (${err.detail})` : ''}`;
    renderDirections();
  });
}

function chooseStart() {
  search.pick((p) => {
    if (!dir.body) return;
    dir.origin = { name: p.name, lng: p.lng, lat: p.lat, isMe: false };
    fetchRoutes();
  }, 'Choose a starting point');
}

function setMode(mode) {
  if (!MODES[mode] || mode === prefs.mode) return;
  prefs.mode = mode;
  savePrefs();
  if (dir.origin) fetchRoutes(); else renderDirections();
}

async function fetchRoutes(keepRoute = false) {
  if (!dir.origin || !dir.dest) return;
  if (dir.controller) dir.controller.abort();
  const controller = dir.controller = new AbortController();
  dir.status = keepRoute && dir.routes.length ? 'Updating route…' : 'Finding routes…';
  if (!keepRoute) {
    dir.routes = [];
    drawRoutes();
  }
  showOriginMarker();
  renderDirections();
  try {
    const data = await requestRoute(dir.origin, dir.dest, prefs.mode, null, controller.signal);
    if (!dir.body || controller !== dir.controller) return; // closed, or a newer request started
    dir.routes = data.routes;
    dir.selected = 0;
    dir.status = data.routes.length ? '' : 'No route found.';
    drawRoutes();
    fitRoutes();
  } catch (e) {
    if (e.name === 'AbortError' || !dir.body || controller !== dir.controller) return;
    dir.status = routeErrorMessage(e.status);
  }
  renderDirections();
}

function requestRoute(from, to, mode, heading, signal) {
  return AtlasAPI.route({
    from: `${from.lng.toFixed(6)},${from.lat.toFixed(6)}`,
    to: `${to.lng.toFixed(6)},${to.lat.toFixed(6)}`,
    mode, units: prefs.units, lang: NAV_LANG,
    heading: heading === null || heading === undefined ? null : Math.round(heading) % 360,
    avoid: dir.avoid,
  }, signal);
}

function routeErrorMessage(status) {
  if (status === 404) return `No ${MODES[prefs.mode].toLowerCase()} route found between these places.`;
  if (status === 429 || status === 503) return 'The routing server is busy. Try again in a moment.';
  return 'Routing isn’t available right now. Check your connection.';
}

function showOriginMarker() {
  if (dir.originMarker) { dir.originMarker.remove(); dir.originMarker = null; }
  if (!dir.origin) return;
  dir.originMarker = new maplibregl.Marker({ element: el('div', { class: dir.origin.isMe ? 'me' : 'origin-dot' }) })
    .setLngLat([dir.origin.lng, dir.origin.lat]).addTo(map);
}

function clearDirections() {
  dir.body = null;
  if (nav.active) stopNavigation();
  if (dir.controller) dir.controller.abort();
  dir.routes = [];
  dir.origin = null;
  if (dir.originMarker) { dir.originMarker.remove(); dir.originMarker = null; }
  drawRoutes();
  clearPin();
  document.documentElement.style.removeProperty('--peek');
}

// ---------- panel ----------
function renderDirections() {
  if (!dir.body) return;
  const route = dir.routes[dir.selected];

  const endpoints = el('div', { class: 'endpoints' },
    el('div', { class: 'endpoint' },
      el('span', { class: 'dot from' }),
      el('span', { class: 'ep-name' }, dir.origin ? dir.origin.name : 'Choose a starting point'),
      el('button', { type: 'button', class: 'link-btn', onclick: chooseStart }, 'Change'),
      dir.origin && !dir.origin.isMe
        ? el('button', { type: 'button', class: 'link-btn', onclick: useMyLocation }, 'Use my location') : null,
    ),
    el('div', { class: 'endpoint' },
      el('span', { class: 'dot to' }),
      el('span', { class: 'ep-name' }, dir.dest.name),
    ),
  );

  const modes = el('div', { class: 'segmented', role: 'group', 'aria-label': 'Travel mode' },
    Object.entries(MODES).map(([key, label]) => el('button', {
      type: 'button', 'aria-pressed': String(prefs.mode === key), onclick: () => setMode(key),
    }, label)));

  // Driving options for this trip (defaults from Settings → Route preferences).
  const avoiding = Object.keys(AVOID).filter((k) => dir.avoid[k]);
  const tripOptions = prefs.mode === 'drive' ? el('div', { class: 'trip-options' },
    el('button', { type: 'button', class: 'link-btn', 'aria-expanded': String(dir.optionsOpen),
      onclick: () => { dir.optionsOpen = !dir.optionsOpen; renderDirections(); } },
    avoiding.length ? `Options · ${avoiding.map((k) => AVOID[k]).join(', ')}` : 'Options'),
    dir.optionsOpen ? el('div', { class: 'actions' }, Object.entries(AVOID).map(([key, label]) => el('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(!!dir.avoid[key]),
      onclick: () => { dir.avoid = { ...dir.avoid, [key]: !dir.avoid[key] }; if (dir.origin) fetchRoutes(); else renderDirections(); },
    }, label))) : null,
  ) : null;

  const canNavigate = route && dir.origin && dir.origin.isMe;
  const options = dir.routes.length ? el('div', { class: 'route-options' },
    dir.routes.map((r, i) => el('div', { class: 'route-option', 'data-selected': String(i === dir.selected) },
      el('button', { type: 'button', class: 'route-pick', 'aria-pressed': String(i === dir.selected), onclick: () => selectRoute(i) },
        el('strong', null, fmtDuration(r.duration)),
        el('span', { class: 'route-meta' }, routeMeta(r, i))),
      i === dir.selected ? el('button', {
        type: 'button', class: 'chip primary', disabled: !canNavigate, onclick: startNavigation,
        title: canNavigate ? null : 'Live guidance needs your location as the start',
      }, icon('arrow'), 'Start') : null,
    ))) : null;

  const actions = route ? el('div', { class: 'actions' },
    el('button', {
      type: 'button', class: 'chip', 'aria-expanded': String(dir.stepsOpen),
      onclick: () => { dir.stepsOpen = !dir.stepsOpen; renderDirections(); if (dir.stepsOpen) sheet.set('full'); },
    }, dir.stepsOpen ? 'Hide steps' : 'Steps'),
    // Live traffic helps choose between the route options (it doesn't change them).
    prefs.mode === 'drive' ? el('button', {
      type: 'button', class: 'chip', 'aria-pressed': prefs.here ? String(trafficOn()) : null,
      onclick: () => { if (prefs.here) setTraffic(!prefs.traffic); else showTrafficSettings(); },
    }, prefs.here ? (trafficOn() ? 'Traffic on' : 'Traffic') : 'Add traffic') : null,
  ) : null;

  const steps = route && dir.stepsOpen ? el('ol', { class: 'steps' },
    route.maneuvers.map((m) => el('li', null,
      el('span', { class: 'step-icon' }, maneuverIcon(m)),
      el('span', { class: 'step-text' }, tr(m.text), m.distance ? el('small', null, fmtDistance(m.distance)) : null)))) : null;

  dir.body.replaceChildren(...[
    endpoints, modes, tripOptions,
    dir.status ? el('p', { class: 'muted route-status' }, dir.status) : null,
    !dir.origin && !dir.status.startsWith('Finding')
      ? el('div', { class: 'actions' }, el('button', { type: 'button', class: 'chip primary', onclick: chooseStart }, 'Choose start')) : null,
    options, actions,
    route && !canNavigate ? el('p', { class: 'muted small' }, 'Live guidance starts from your current location.') : null,
    steps,
    route ? el('p', { class: 'muted small' }, trafficOn()
      ? 'Routes by Valhalla using OpenStreetMap data. Traffic shown by HERE; arrival times don’t include it, so compare the routes on the map. Check road signs and conditions.'
      : 'Routes by Valhalla using OpenStreetMap data. No live traffic. Check road signs and conditions.') : null,
  ].filter(Boolean));
}

// ---------- live navigation ----------
const nav = {
  active: false, route: null, cum: [], total: 0, stopWatch: null,
  following: true, offCount: 0, lastReroute: 0, rerouting: false, spoken: new Set(),
  segIndex: 0, puck: null, arrived: false, lastFix: null, summary: null, summaryTimer: null,
  // progress: where we are on the route ({index, point}); trail: travelled coordinates from
  // earlier routes of this journey (before reroutes); start: where the journey began.
  progress: null, trail: [], offTrack: [], start: null, heading: null, headingFrom: null,
  ui: {
    banner: $('#nav-banner'), arrow: $('#nav-arrow'), dist: $('#nav-dist'), text: $('#nav-text'),
    bar: $('#nav-bar'), eta: $('#nav-eta'), remaining: $('#nav-remaining'),
    mute: $('#nav-mute'), end: $('#nav-end'), recenter: $('#nav-recenter'),
    lanes: $('#nav-lanes'), then: $('#nav-then'), speed: $('#nav-speed'),
  },
};

function setNavRoute(route) {
  nav.route = route;
  nav.cum = cumulative(route.coords);
  nav.total = nav.cum[nav.cum.length - 1];
  nav.segIndex = 0;
  nav.offCount = 0;
  nav.progress = null;
  nav.spoken.clear();
  dir.routes = [route];
  dir.selected = 0;
  drawRoutes();
}

function startNavigation() {
  const route = dir.routes[dir.selected];
  if (!route || !dir.origin || !dir.origin.isMe) return;
  nav.active = true;
  nav.arrived = false;
  clearInterval(nav.summaryTimer);
  nav.summaryTimer = setInterval(refreshSummary, 30000);
  nav.following = true;
  nav.lastFix = null;
  nav.trail = [];
  nav.offTrack = [];
  nav.start = route.coords[0];
  nav.heading = bearing(route.coords[0], route.coords[Math.min(1, route.coords.length - 1)]);
  nav.headingFrom = null;
  setNavRoute(route);
  if (dir.originMarker) { dir.originMarker.remove(); dir.originMarker = null; }

  document.body.dataset.nav = 'on';
  nav.ui.banner.hidden = false;
  nav.ui.bar.hidden = false;
  renderMute();
  showInstruction(route.maneuvers[0], null);
  updateSummary(nav.total, route.duration);
  speak(route.maneuvers[0].pre);
  nav.spoken.add('0:pre');

  map.easeTo({ center: route.coords[0], zoom: prefs.mode === 'drive' ? 17 : 18, pitch: 50,
    bearing: bearing(route.coords[0], route.coords[Math.min(1, route.coords.length - 1)]), padding: navPadding(), duration: 800 });

  nav.stopWatch = device.watch(onFix, (err) => {
    if (err.code === 1) { toast('Location permission was turned off', 'Guidance has stopped.', 6000); stopNavigation(); }
    else toast('Waiting for GPS…', null, 3000);
  }, dir.dest && dir.dest.name);
  device.keepAwake();
}

function stopNavigation() {
  if (!nav.active) return;
  nav.active = false;
  clearInterval(nav.summaryTimer);
  nav.summaryTimer = null;
  nav.summary = null;
  nav.progress = null;
  nav.trail = [];
  nav.offTrack = [];
  nav.start = null;
  nav.heading = null;
  nav.headingFrom = null;
  drawRoutes(); // back to the plain planner look (no grey trail or start dot)
  if (nav.stopWatch) nav.stopWatch();
  nav.stopWatch = null;
  if (nav.puck) { nav.puck.remove(); nav.puck = null; }
  device.stopSpeaking();
  device.allowSleep();
  delete document.body.dataset.nav;
  nav.ui.banner.hidden = true;
  nav.ui.lanes.hidden = true;
  nav.ui.then.hidden = true;
  nav.ui.speed.hidden = true;
  nav.ui.bar.hidden = true;
  nav.ui.recenter.hidden = true;
  map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 500 });
  // Back to the planner, re-planned from where the user is now.
  if (dir.body) useMyLocation(true);
}

function navPadding() {
  return wideQuery.matches ? { top: 160, bottom: 120, left: 0, right: 0 } : { top: 200, bottom: 160, left: 0, right: 0 };
}

// Direction of the marker and the map. It only changes on real movement: a trustworthy speed
// with a device heading, or a move longer than the GPS error since the last change. When standing
// still it keeps the last direction, so GPS jitter (snapping back and forth across a corner,
// noisy headings at low speed) can't spin it. Changes are smoothed to soak up single bad fixes.
function stableHeading(pos, p, acc, snap) {
  const speed = Number.isFinite(pos.coords.speed) ? pos.coords.speed : null;
  const minSpeed = prefs.mode === 'drive' ? 2 : 0.8; // m/s: ~7 km/h driving, ~3 km/h on foot or bike
  if (!nav.headingFrom) { nav.headingFrom = p; return nav.heading; }
  const moved = haversine(nav.headingFrom, p);
  const movedEnough = moved >= Math.max(8, acc);
  const slow = speed !== null && speed < minSpeed * 0.5;

  let candidate = null;
  if (Number.isFinite(pos.coords.heading) && speed !== null && speed >= minSpeed) {
    candidate = pos.coords.heading; // the device's own heading is good at speed
  } else if (movedEnough && !slow) {
    candidate = snap
      ? bearing(nav.route.coords[snap.index], nav.route.coords[snap.index + 1]) // follow the road
      : bearing(nav.headingFrom, p); // off route: the way we actually moved
  }
  if (candidate === null) return nav.heading; // stationary or unreliable: hold still

  nav.headingFrom = p;
  if (nav.heading === null || nav.heading === undefined) nav.heading = candidate;
  else {
    const diff = ((candidate - nav.heading + 540) % 360) - 180; // shortest turn, -180..180
    nav.heading = (nav.heading + diff * 0.6 + 360) % 360;
  }
  return nav.heading;
}

function onFix(pos) {
  if (!nav.active || !nav.route || nav.arrived) return;
  const p = [pos.coords.longitude, pos.coords.latitude];
  const acc = pos.coords.accuracy || 50;
  const route = nav.route;
  const snap = snapToRoute(route.coords, nav.cum, p, nav.segIndex - 3, prefs.mode === 'drive' ? 1000 : 300);
  if (!snap) return;
  const onRoute = snap.dist <= Math.max(35, acc);
  if (onRoute) nav.segIndex = Math.max(nav.segIndex, snap.index);

  const heading = stableHeading(pos, p, acc, onRoute ? snap : null);
  showSpeed(pos.coords.speed);
  const shown = onRoute ? snap.point : p;
  if (onRoute) { nav.progress = { index: snap.index, point: snap.point }; drawRoutes(); }
  drawPuck(shown, heading);
  nav.lastFix = { p, heading };

  if (nav.following) {
    map.easeTo({ center: shown, bearing: heading === null ? map.getBearing() : heading,
      zoom: prefs.mode === 'drive' ? 17 : 18, pitch: 50, padding: navPadding(), duration: 900 });
  }

  // Off-route: several poor matches in a row with a reasonable GPS fix. Positions while off the
  // route are kept, so the grey trail follows where you actually went if Atlas reroutes.
  if (!onRoute && acc < 60) { nav.offCount++; nav.offTrack.push(p); } else { nav.offCount = 0; if (onRoute) nav.offTrack = []; }
  if (nav.offCount >= 3 && !nav.rerouting && Date.now() - nav.lastReroute > 10000) {
    reroute(p, heading);
    return;
  }
  if (!onRoute) return;

  const remaining = Math.max(0, nav.total - snap.along);
  const mi = route.maneuvers.findIndex((m) => snap.index >= m.begin && snap.index < m.end);
  const cur = mi < 0 ? route.maneuvers.length - 1 : mi;
  const next = route.maneuvers[cur + 1] || route.maneuvers[cur];
  const toNext = Math.max(0, nav.cum[Math.min(next.begin, nav.cum.length - 1)] - snap.along);

  // Remaining time: rest of the current step pro rata, plus later steps.
  const m = route.maneuvers[cur];
  const stepLen = (nav.cum[m.end] - nav.cum[m.begin]) || 1;
  const stepLeft = Math.max(0, nav.cum[m.end] - snap.along) / stepLen;
  const timeLeft = m.duration * stepLeft + route.maneuvers.slice(cur + 1).reduce((s, x) => s + x.duration, 0);

  const arriveRadius = prefs.mode === 'drive' ? 40 : 20;
  if (remaining <= arriveRadius) {
    nav.arrived = true;
    const last = route.maneuvers[route.maneuvers.length - 1];
    showInstruction(last, 0);
    nav.ui.lanes.hidden = true;
    nav.ui.then.hidden = true;
    nav.ui.dist.textContent = 'Arrived';
    speak(last.pre || 'You have arrived.');
    updateSummary(0, 0);
    return;
  }

  showInstruction(next, toNext, route.maneuvers[route.maneuvers.indexOf(next) + 1]);
  updateSummary(remaining, timeLeft);

  // Voice prompts: an early alert, then the full instruction just before the turn.
  const far = prefs.mode === 'drive' ? 400 : 120;
  const near = prefs.mode === 'drive' ? 80 : 25;
  const idx = route.maneuvers.indexOf(next);
  if (toNext <= near && !nav.spoken.has(idx + ':pre')) {
    nav.spoken.add(idx + ':pre'); nav.spoken.add(idx + ':alert');
    speak(next.pre);
  } else if (toNext <= far && toNext > near * 2 && next.alert && !nav.spoken.has(idx + ':alert')) {
    nav.spoken.add(idx + ':alert');
    speak(`In ${spokenDistance(toNext)}, ${next.alert.replace(/^./, (c) => c.toLowerCase())}`);
  }
}

async function reroute(p, heading) {
  nav.rerouting = true;
  nav.lastReroute = Date.now();
  nav.ui.dist.textContent = '';
  nav.ui.text.textContent = 'Rerouting…';
  speak('Rerouting.');
  try {
    const data = await requestRoute({ lng: p[0], lat: p[1] }, dir.dest, prefs.mode, heading, undefined);
    if (!nav.active || nav.arrived) return;
    if (data.routes[0]) {
      // Keep what was travelled on the old route (up to where we left it) as grey trail.
      const old = nav.route;
      if (nav.progress) nav.trail.push(...old.coords.slice(0, nav.progress.index + 1), nav.progress.point);
      nav.trail.push(...nav.offTrack, p);
      nav.offTrack = [];
      setNavRoute(data.routes[0]);
      showInstruction(data.routes[0].maneuvers[0], null);
      speak(data.routes[0].maneuvers[0].pre);
      nav.spoken.add('0:pre');
    }
  } catch (e) {
    if (nav.active) toast('Couldn’t reroute', routeErrorMessage(e.status), 5000);
  } finally {
    nav.rerouting = false;
    nav.offCount = 0;
  }
}

// Banner for maneuver m at `distance` metres; `after` is the maneuver following it.
function showInstruction(m, distance, after) {
  nav.ui.arrow.replaceChildren(maneuverIcon(m));
  nav.ui.dist.textContent = distance === null || distance === undefined ? '' : fmtDistance(distance);
  nav.ui.text.textContent = tr(m.text);
  // The lane strip and "Then" chip sit just under the banner, whose height depends on the text.
  document.documentElement.style.setProperty('--banner-h', `${nav.ui.banner.offsetHeight + 8}px`);

  // Lane strip: shown on approach (1 km driving, 300 m otherwise) where OpenStreetMap has lane
  // data with at least one recommended lane.
  const near = distance !== null && distance !== undefined && distance <= (prefs.mode === 'drive' ? 1000 : 300);
  const lanes = near && m.lanes && m.lanes.some((l) => l.active) ? m.lanes : null;
  nav.ui.lanes.hidden = !lanes;
  if (lanes) nav.ui.lanes.replaceChildren(...lanes.map(laneIcon));

  // "Then": the turn after this one, when it comes soon after (Google/Waze style).
  const gap = after && nav.cum.length ? nav.cum[Math.min(after.begin, nav.cum.length - 1)] - nav.cum[Math.min(m.begin, nav.cum.length - 1)] : Infinity;
  const showThen = after && after !== m && gap <= (prefs.mode === 'drive' ? 300 : 80);
  nav.ui.then.hidden = !showThen;
  if (showThen) nav.ui.then.replaceChildren(el('span', null, 'Then'), maneuverIcon(after));
}

// Current speed bubble (from GPS; hidden when the phone doesn't report speed).
function showSpeed(speed) {
  const ok = Number.isFinite(speed) && speed >= 0;
  nav.ui.speed.hidden = !ok;
  if (!ok) return;
  const mph = prefs.units === 'mi';
  nav.ui.speed.querySelector('strong').textContent = String(Math.round(speed * (mph ? 2.23694 : 3.6)));
  nav.ui.speed.querySelector('span').textContent = mph ? 'mph' : 'km/h';
}
// Route option detail line: "3.7 km · Arrive 4:49 PM · Best route".
function routeMeta(r, i) {
  // If an avoided road type is still on the route, there was no way round it: say so.
  const forced = (k, has) => (dir.avoid && dir.avoid[k] && has ? `Includes ${k === 'tolls' ? 'tolls' : 'a ferry'} (no way round)` : null);
  return [fmtDistance(r.distance), `Arrive ${arrivalClock(r.duration)}`, i === 0 ? 'Best route' : null,
    forced('tolls', r.toll) || (r.toll ? 'Tolls' : null), forced('ferries', r.ferry) || (r.ferry ? 'Ferry' : null),
    dir.avoid && dir.avoid.highways && r.highway ? 'Includes motorway (no way round)' : null].filter(Boolean).join(' · ');
}
// Keep the planner's arrival times current while it's open (text only, so scroll position stays).
setInterval(() => {
  if (!dir.body || nav.active) return;
  dir.body.querySelectorAll('.route-meta').forEach((span, i) => {
    if (dir.routes[i]) span.textContent = routeMeta(dir.routes[i], i);
  });
}, 60000);

// Bottom bar: "Arrive 4:49 PM" with "7 min · 3.7 km" underneath. The latest values are kept so
// the arrival time can be refreshed while standing still (see refreshSummary).
function updateSummary(remaining, seconds) {
  nav.summary = { remaining, seconds };
  if (!(seconds > 0)) {
    nav.ui.eta.textContent = 'Arrived';
    nav.ui.remaining.textContent = '';
    return;
  }
  nav.ui.eta.textContent = `Arrive ${arrivalClock(seconds)}`;
  nav.ui.remaining.textContent = `${fmtDuration(seconds)} · ${fmtDistance(remaining)}`;
}
const arrivalClock = (seconds) => fmtClock(new Date(Date.now() + seconds * 1000));

// Without new GPS fixes (e.g. stopped at lights) the remaining time stays the same, so the
// arrival time has to move later as the clock runs.
function refreshSummary() {
  if (nav.active && !nav.arrived && nav.summary) updateSummary(nav.summary.remaining, nav.summary.seconds);
}
function spokenDistance(m) {
  const t = fmtDistance(m);
  return t.replace(/ m$/, ' metres').replace(/ km$/, ' kilometres').replace(/ yd$/, ' yards').replace(/ mi$/, ' miles');
}

function drawPuck(lngLat, heading) {
  if (!nav.puck) {
    nav.puck = new maplibregl.Marker({ element: markerElement(), rotationAlignment: 'map' })
      .setLngLat(lngLat).addTo(map);
  }
  nav.puck.setLngLat(lngLat);
  if (heading !== null) nav.puck.setRotation(heading);
}

// ---------- voice (on-device speech) ----------
function speak(text) {
  if (!prefs.voice || !text) return;
  device.speak(tr(text), NAV_LANG); // English street names where the map has them
}
function renderMute() {
  nav.ui.mute.replaceChildren(icon(prefs.voice ? 'volume' : 'volumeOff'));
  nav.ui.mute.setAttribute('aria-pressed', String(prefs.voice));
  nav.ui.mute.setAttribute('aria-label', prefs.voice ? 'Mute voice guidance' : 'Unmute voice guidance');
}
nav.ui.mute.addEventListener('click', () => {
  prefs.voice = !prefs.voice;
  savePrefs();
  if (!prefs.voice) device.stopSpeaking();
  renderMute();
});
nav.ui.end.addEventListener('click', stopNavigation);

// Stop following when the user moves the map; offer to re-centre.
if (typeof map !== 'undefined' && map) {
  map.on('dragstart', () => {
    if (!nav.active) return;
    nav.following = false;
    nav.ui.recenter.hidden = false;
  });
}
nav.ui.recenter.addEventListener('click', () => {
  nav.following = true;
  nav.ui.recenter.hidden = true;
  if (nav.lastFix) map.easeTo({ center: nav.lastFix.p, zoom: prefs.mode === 'drive' ? 17 : 18, pitch: 50, padding: navPadding() });
});

// The web wake lock is dropped when the page is hidden; take it again on return.
document.addEventListener('visibilitychange', () => {
  if (nav.active && document.visibilityState === 'visible' && device.needsWakeRefresh()) device.keepAwake();
});
