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

  function errCode(e) {
    const text = `${(e && e.code) || ''} ${(e && e.message) || ''}`;
    if (/GLOC-0003|denied/i.test(text)) return 1;
    if (/GLOC-000[79]|not enabled|disabled/i.test(text)) return 'off';
    if (/GLOC-0010|time/i.test(text)) return 3;
    if (e && typeof e.code === 'number') return e.code === 3 ? 3 : e.code;
    return 2;
  }

  return {
    available: () => !!Geo || 'geolocation' in navigator,
    native: !!Geo,

    getCurrent({ timeout = 20000, maximumAge = 10000 } = {}) {
      if (Geo) {
        return Geo.getCurrentPosition({ enableHighAccuracy: true, timeout, maximumAge })
          .catch((e) => { throw { code: errCode(e) }; });
      }
      return new Promise((resolve, reject) => {
        if (!('geolocation' in navigator)) return reject({ code: 2 });
        navigator.geolocation.getCurrentPosition(resolve, (e) => reject({ code: errCode(e) }),
          { enableHighAccuracy: true, timeout, maximumAge });
      });
    },

    // Returns a stop() function.
    watch(onPos, onErr) {
      if (Geo) {
        let id = null; let stopped = false;
        Geo.watchPosition({ enableHighAccuracy: true, timeout: 30000, maximumAge: 3000, interval: 1000, minimumUpdateInterval: 500 },
          (pos, err) => {
            if (stopped) return;
            if (err) onErr({ code: errCode(err) });
            else if (pos) onPos(pos);
          })
          .then((cid) => { id = cid; if (stopped) Geo.clearWatch({ id }).catch(() => {}); },
            (e) => onErr({ code: errCode(e) }));
        return () => { stopped = true; if (id) Geo.clearWatch({ id }).catch(() => {}); };
      }
      const wid = navigator.geolocation.watchPosition(onPos, (e) => onErr({ code: errCode(e) }),
        { enableHighAccuracy: true, maximumAge: 3000, timeout: 30000 });
      return () => navigator.geolocation.clearWatch(wid);
    },
  };
})();

// User-facing text for a location error from AtlasLocation.
function locationErrorText(code) {
  if (code === 1) return 'Location permission is off for Atlas. You can turn it on in Android Settings → Apps → Atlas → Permissions.';
  if (code === 'off') return 'Location is switched off. Turn on Location in your phone’s quick settings.';
  if (code === 3) return 'Still waiting for GPS. Try near a window or outdoors.';
  return 'Your device couldn’t provide a location.';
}
