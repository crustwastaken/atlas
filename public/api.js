// Atlas API layer: search, place details and routing.
//
// - Web version (served by the Atlas server): always goes through the server's /api proxy.
// - Android app: goes direct to Photon / Nominatim / Valhalla by default, or through the user's own
//   Atlas server if one is set in Settings. Native HTTP (CapacitorHttp) is used in the app so requests
//   carry an identifying User-Agent and keep working during background navigation.
'use strict';

const AtlasAPI = (() => {
  const G = window.AtlasGeo;
  const cap = window.Capacitor;
  const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const http = native && window.capacitorExports ? window.capacitorExports.CapacitorHttp : null;
  const APP_UA = 'Atlas-privacy-map/0.5 (Android app)';

  const nominatimQueue = G.makeQueue(1100, 8);
  const valhallaQueue = G.makeQueue(1000, 6);
  const searchCache = new G.Cache(200, 10 * 60 * 1000);
  const placeCache = new G.Cache(200, 30 * 60 * 1000);
  const routeCache = new G.Cache(50, 5 * 60 * 1000);

  // Where requests go right now.
  function connection() {
    if (!native) return { proxy: true, base: '' };
    const url = (prefs.serverUrl || '').trim().replace(/\/$/, '');
    return url ? { proxy: true, base: url } : { proxy: false, base: null };
  }

  const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

  // GET JSON. Returns { status, data }. Throws GeoError(504) if unreachable, AbortError if aborted.
  async function getJson(url, signal, timeoutMs = 12000) {
    if (signal && signal.aborted) throw abortError();
    if (http) {
      // Native HTTP can't be cancelled; ignore the result if the caller has moved on.
      let res;
      try {
        res = await http.get({ url, headers: { Accept: 'application/json', 'User-Agent': APP_UA },
          connectTimeout: timeoutMs, readTimeout: timeoutMs, responseType: 'json' });
      } catch {
        throw new G.GeoError(504, 'unreachable');
      }
      if (signal && signal.aborted) throw abortError();
      let data = res.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch { data = {}; } }
      return { status: res.status, data };
    }
    let res;
    try {
      res = await fetch(url, { signal, cache: 'no-store', headers: { Accept: 'application/json' } });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new G.GeoError(504, 'unreachable');
    }
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }

  async function viaProxy(base, path, params, signal) {
    const { status, data } = await getJson(`${base}/api/${path}?${new URLSearchParams(params)}`, signal);
    if (status < 200 || status >= 300) throw new G.GeoError(status, (data && data.error) || 'error');
    return data;
  }

  async function direct(url, service, signal, queue) {
    const run = () => getJson(url, signal);
    const { status, data } = await (queue ? queue(run) : run());
    if (status < 200 || status >= 300) throw G.upstreamStatus(status, service);
    return data;
  }

  async function search({ q, lat, lon }, signal) {
    const c = connection();
    if (c.proxy) return viaProxy(c.base, 'search', { q, lat, lon }, signal);
    const url = G.searchUrl(G.DEFAULTS.photon, q, lat, lon);
    const hit = searchCache.get(url);
    if (hit) return hit;
    const out = G.normalizeSearch(await direct(url, 'search', signal));
    searchCache.set(url, out);
    return out;
  }

  async function reverse({ lat, lon }, signal) {
    const c = connection();
    if (c.proxy) return viaProxy(c.base, 'reverse', { lat, lon }, signal);
    const url = G.reverseUrl(G.DEFAULTS.photon, lat, lon);
    const hit = searchCache.get(url);
    if (hit) return hit;
    const out = G.normalizeSearch(await direct(url, 'search', signal));
    searchCache.set(url, out);
    return out;
  }

  async function place(osm, signal) {
    const c = connection();
    if (c.proxy) return viaProxy(c.base, 'place', { osm }, signal);
    const url = G.placeUrl(G.DEFAULTS.nominatim, osm);
    const hit = placeCache.get(osm);
    if (hit) return hit;
    const out = G.normalizePlace(await direct(url, 'place', signal, nominatimQueue), osm);
    placeCache.set(osm, out);
    return out;
  }

  // opts: { from, to, mode, units, lang, heading? } with from/to as 'lng,lat'
  async function route(opts, signal) {
    const c = connection();
    if (c.proxy) {
      const params = { from: opts.from, to: opts.to, mode: opts.mode, units: opts.units, lang: opts.lang };
      if (opts.heading !== null && opts.heading !== undefined) params.heading = String(opts.heading);
      return viaProxy(c.base, 'route', params, signal);
    }
    const req = G.routeRequest(G.DEFAULTS.valhalla, opts);
    const hit = routeCache.get(req.key);
    if (hit) return hit;
    const out = G.normalizeRoute(await direct(req.url, 'route', signal, valhallaQueue), req.miles);
    routeCache.set(req.key, out);
    return out;
  }

  return { native, connection, search, reverse, place, route };
})();

// Location: Android's fused location service in the app (@capacitor/geolocation), the browser's
// Geolocation API elsewhere. The WebView's built-in geolocation is slow or fails on many phones.
// Errors are normalised to { code }: 1 = permission denied, 'off' = location services off,
// 3 = timed out, 2 = anything else.
const AtlasLocation = (() => {
  const cap = window.Capacitor;
  const Geo = AtlasAPI.native && cap && cap.registerPlugin ? cap.registerPlugin('Geolocation') : null;

  // Normalised error, keeping the raw code/message so the UI can show it for diagnosis.
  function toError(e) {
    const raw = `${(e && e.code) || ''} ${(e && e.message) || ''}`.trim();
    let code = 2;
    if (/GLOC-0003|denied/i.test(raw) || (e && e.code === 1)) code = 1;
    else if (/GLOC-000[79]|not enabled|disabled/i.test(raw)) code = 'off';
    else if (/GLOC-0010|timed? ?out|timeout/i.test(raw) || (e && e.code === 3)) code = 3;
    return { code, detail: raw.slice(0, 120) };
  }

  // One position. `precise: false` lets Android answer from Wi-Fi / mobile masts or its last
  // known position, which works indoors and is usually instant (as Google Maps does first).
  function getCurrent({ precise = true, timeout = 20000, maximumAge = 10000 } = {}) {
    if (Geo) {
      return Geo.getCurrentPosition({ enableHighAccuracy: precise, timeout, maximumAge })
        .catch((e) => { throw toError(e); });
    }
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) return reject({ code: 2, detail: 'no geolocation' });
      navigator.geolocation.getCurrentPosition(resolve, (e) => reject(toError(e)),
        { enableHighAccuracy: precise, timeout, maximumAge });
    });
  }

  // Quick-then-precise: a fast approximate fix first, then a precise one if it comes in time.
  // Resolves with the first fix it gets; rejects only if both attempts fail.
  async function getBest({ timeout = 20000 } = {}) {
    try {
      return await getCurrent({ precise: false, timeout: Math.min(10000, timeout), maximumAge: 2 * 60 * 1000 });
    } catch (quickErr) {
      if (quickErr.code === 1 || quickErr.code === 'off') throw quickErr;
      return getCurrent({ precise: true, timeout, maximumAge: 30000 });
    }
  }

  // Continuous updates. Shows a quick approximate fix first, then keeps a precise watch running.
  // GPS timeouts indoors are reported (code 3) but never stop the watch; it is restarted instead.
  // Returns a stop() function.
  function watch(onPos, onErr) {
    let stopped = false;
    let gotFix = false;
    let id = null;
    let restartTimer = null;
    const deliver = (pos) => { if (!stopped) { gotFix = true; onPos(pos); } };
    const fail = (err) => {
      if (stopped) return;
      if (err.code === 3 && gotFix) return; // already showing a position; keep refining quietly
      onErr(err);
    };

    // The quick fix is only used if nothing better has arrived yet.
    getCurrent({ precise: false, timeout: 10000, maximumAge: 2 * 60 * 1000 }).then((pos) => { if (!gotFix) deliver(pos); }, (e) => {
      if (e.code === 1 || e.code === 'off') fail(e);
    });

    const start = () => {
      if (stopped) return;
      if (Geo) {
        Geo.watchPosition({ enableHighAccuracy: true, timeout: 60000, maximumAge: 5000, interval: 2000, minimumUpdateInterval: 1000 },
          (pos, err) => {
            if (stopped) return;
            if (pos) return deliver(pos);
            if (!err) return;
            const e = toError(err);
            fail(e);
            if (e.code === 3 || e.code === 2) { // the watch may have ended: start a fresh one shortly
              if (id) Geo.clearWatch({ id }).catch(() => {});
              id = null;
              clearTimeout(restartTimer);
              restartTimer = setTimeout(start, 3000);
            }
          })
          .then((cid) => { id = cid; if (stopped) Geo.clearWatch({ id }).catch(() => {}); },
            (e) => fail(toError(e)));
      } else {
        id = navigator.geolocation.watchPosition(deliver, (e) => fail(toError(e)),
          { enableHighAccuracy: true, maximumAge: 5000, timeout: 60000 });
      }
    };
    start();

    return () => {
      stopped = true;
      clearTimeout(restartTimer);
      if (id === null) return;
      if (Geo) Geo.clearWatch({ id }).catch(() => {});
      else navigator.geolocation.clearWatch(id);
    };
  }

  return { available: () => !!Geo || 'geolocation' in navigator, native: !!Geo, getCurrent, getBest, watch };
})();

// User-facing text for a location error from AtlasLocation.
function locationErrorText(code) {
  if (code === 1) return 'Location permission is off for Atlas. You can turn it on in Android Settings → Apps → Atlas → Permissions.';
  if (code === 'off') return 'Location is switched off. Turn on Location in your phone’s quick settings.';
  if (code === 3) return 'Android hasn’t provided a position yet. Check that Location is on and, for indoor use, that Wi-Fi scanning (Location → Location services) is on.';
  return 'Your device couldn’t provide a location.';
}
