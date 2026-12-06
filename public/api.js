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

  // Names and addresses in the phone's language where the services have it (e.g. "The Dubai
  // Mall" rather than "دبي مول" on an English phone; Arabic phones keep the Arabic names).
  const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();

  async function search({ q, lat, lon, near = false, tag = null }, signal) {
    const c = connection();
    if (c.proxy) {
      const params = { q, lat, lon, lang };
      if (near) params.near = '1';
      if (tag) params.tag = tag;
      return viaProxy(c.base, 'search', params, signal);
    }
    const url = G.searchUrl(G.DEFAULTS.photon, q, lat, lon, near, tag, lang);
    const hit = searchCache.get(url);
    if (hit) return hit;
    const out = G.normalizeSearch(await direct(url, 'search', signal));
    searchCache.set(url, out);
    return out;
  }

  async function reverse({ lat, lon }, signal) {
    const c = connection();
    if (c.proxy) return viaProxy(c.base, 'reverse', { lat, lon, lang }, signal);
    const url = G.reverseUrl(G.DEFAULTS.photon, lat, lon, lang);
    const hit = searchCache.get(url);
    if (hit) return hit;
    const out = G.normalizeSearch(await direct(url, 'search', signal));
    searchCache.set(url, out);
    return out;
  }

  async function place(osm, signal) {
    const c = connection();
    if (c.proxy) return viaProxy(c.base, 'place', { osm, lang }, signal);
    const url = G.placeUrl(G.DEFAULTS.nominatim, osm, lang);
    const hit = placeCache.get(url);
    if (hit) return hit;
    const out = G.normalizePlace(await direct(url, 'place', signal, nominatimQueue), osm);
    placeCache.set(url, out);
    return out;
  }

  // opts: { from, to, mode, units, lang, heading? } with from/to as 'lng,lat'
  async function route(opts, signal) {
    const c = connection();
    if (c.proxy) {
      const params = { from: opts.from, to: opts.to, mode: opts.mode, units: opts.units, lang: opts.lang };
      if (opts.heading !== null && opts.heading !== undefined) params.heading = String(opts.heading);
      const avoid = Object.keys(opts.avoid || {}).filter((k) => opts.avoid[k]);
      if (avoid.length) params.avoid = avoid.join(',');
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

// Location. In the Android app this uses Atlas's own native plugin (AtlasLocationPlugin.java):
// last known position, then Google Play services fused location (Wi-Fi, masts, GPS), then
// Android's network/GPS providers. In a browser it uses the Geolocation API.
// Errors are normalised to { code, detail }: 1 = permission denied, 'off' = location switched off,
// 3 = no position yet, 2 = anything else.
const AtlasLocation = (() => {
  const cap = window.Capacitor;
  const P = AtlasAPI.native && cap && cap.registerPlugin ? cap.registerPlugin('AtlasLocation') : null;

  function toError(e) {
    const raw = `${(e && e.code) || ''} ${(e && e.message) || ''}`.trim();
    let code = 2;
    if (/DENIED|denied/.test(raw) || (e && e.code === 1)) code = 1;
    else if (/\bOFF\b|switched off|not enabled/i.test(raw)) code = 'off';
    else if (/TIMEOUT|timed? ?out/i.test(raw) || (e && e.code === 3)) code = 3;
    return { code, detail: raw.slice(0, 140) };
  }

  // Native results -> Geolocation-API-shaped positions, so the rest of the app needn't care.
  const toPosition = (r) => ({
    coords: { latitude: r.latitude, longitude: r.longitude, accuracy: r.accuracy,
      heading: r.heading === null ? null : r.heading, speed: r.speed === null ? null : r.speed },
    timestamp: r.time, source: r.source,
  });

  // Ask for permission once if it hasn't been decided. The native side makes the final check
  // (approximate-only permission is accepted).
  let permissionAsked = false;
  async function ensurePermission() {
    if (!P || permissionAsked) return;
    permissionAsked = true;
    try {
      const s = await P.checkPermissions();
      if (s.location !== 'granted') await P.requestPermissions();
    } catch { /* fall through; getLocation reports DENIED if needed */ }
  }

  // If Location or Google Location Accuracy (Wi-Fi/mast positioning) is off, show Google's
  // one-tap dialog to turn it on, as Google Maps does. Asked at most once per app session, and
  // only when the app actually needs a position. Without it, indoor positioning can't work.
  let accuracyPromise = null;
  function ensureAccuracy() {
    if (!P) return Promise.resolve(null);
    if (!accuracyPromise) {
      accuracyPromise = (async () => {
        const d = await diagnostics();
        if (!d || d.error || (d.locationOn && d.networkProvider)) return d;
        try { return await P.requestAccuracy(); } catch { return d; }
      })();
    }
    return accuracyPromise;
  }
  // True when Wi-Fi/mast positioning is known to be unavailable (so indoor fixes will fail).
  async function accuracyOff() {
    const d = await diagnostics();
    return !!(d && !d.error && d.locationOn && !d.networkProvider);
  }

  // One position. `precise: false` lets Android answer from Wi-Fi / masts or its last known
  // position, which works indoors and is usually instant (as Google Maps does first).
  async function getCurrent({ precise = true, timeout = 20000, maximumAge = 10000 } = {}) {
    if (P) {
      await ensurePermission();
      await ensureAccuracy();
      try {
        return toPosition(await P.getLocation({ precise, timeout, maximumAge }));
      } catch (e) {
        const err = toError(e);
        if (err.code === 3 && await accuracyOff()) err.code = 'accuracy';
        throw err;
      }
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

  // Continuous updates: a quick approximate fix first, then live updates (precise GPS when
  // available, network location indoors). A worse fix only replaces a better one once the better
  // one is 10 s old. If nothing arrives in 20 s, onErr gets code 3 with diagnostics; updates
  // keep running. Returns a stop() function.
  function watch(onPos, onErr) {
    let stopped = false;
    let last = null; // { acc, at }
    let webId = null;
    let listener = null;

    const deliver = (pos) => {
      if (stopped) return;
      const acc = pos.coords.accuracy || 9999;
      const now = Date.now();
      if (last && acc > last.acc * 1.5 && now - last.at < 10000) return; // keep the better recent fix
      last = { acc, at: now };
      onPos(pos);
    };
    const fail = (err) => { if (!stopped) onErr(err); };

    const quick = () => getCurrent({ precise: false, timeout: 10000, maximumAge: 2 * 60 * 1000 }).then(deliver, (e) => {
      if (e.code === 1 || e.code === 'off') fail(e);
    });

    if (P) {
      (async () => {
        // Permission and the accuracy dialog come first, so the watch starts with the final settings.
        await ensurePermission();
        await ensureAccuracy();
        if (stopped) return;
        quick();
        listener = await P.addListener('location', (r) => deliver(toPosition(r)));
        if (stopped) { listener.remove(); return; }
        try { await P.startWatch(); } catch (e) { fail(toError(e)); }
      })();
    } else if ('geolocation' in navigator) {
      quick();
      webId = navigator.geolocation.watchPosition(deliver, (e) => {
        const err = toError(e);
        if (err.code !== 3) fail(err);
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 60000 });
    }

    const slowTimer = setTimeout(async () => {
      if (stopped || last) return;
      fail({ code: (await accuracyOff()) ? 'accuracy' : 3, detail: await diagnosticsText() });
    }, 20000);

    return () => {
      stopped = true;
      clearTimeout(slowTimer);
      if (P) {
        if (listener) listener.remove();
        P.stopWatch().catch(() => {});
      } else if (webId !== null) {
        navigator.geolocation.clearWatch(webId);
      }
    };
  }

  // What the phone reports about its location setup (app only). Shown in Settings → Location check.
  async function diagnostics() {
    if (!P) return null;
    try { return await P.diagnostics(); } catch (e) { return { error: toError(e).detail }; }
  }
  async function diagnosticsText() {
    const d = await diagnostics();
    if (!d) return '';
    if (d.error) return d.error;
    const yn = (v) => (v ? 'on' : 'off');
    return `Play services ${d.playServices ? 'yes' : 'no'}, precise ${yn(d.finePermission)}, approx ${yn(d.coarsePermission)}, `
      + `location ${yn(d.locationOn)}, GPS ${yn(d.gpsProvider)}, network ${yn(d.networkProvider)}, Android API ${d.android}`;
  }

  return {
    available: () => !!P || 'geolocation' in navigator, native: !!P,
    getCurrent, getBest, watch, diagnostics, diagnosticsText,
    // Always shows the dialog if needed (used by Settings → Location check).
    requestAccuracy: () => (P ? P.requestAccuracy().catch(() => null) : Promise.resolve(null)),
  };
})();

// User-facing text for a location error from AtlasLocation.
function locationErrorText(code) {
  if (code === 1) {
    return AtlasAPI.native
      ? 'Location permission is off for Atlas. You can turn it on in Android Settings → Apps → Atlas → Permissions.'
      : 'Location is blocked for this site. Allow it in your browser’s site settings.';
  }
  if (code === 'off') return 'Location is switched off. Turn on Location in your phone’s quick settings.';
  if (code === 'accuracy') return 'Google Location Accuracy is off, so Atlas can only use GPS, which rarely works indoors. Go near a window or outdoors, or turn it on in Settings → Location check.';
  if (code === 3) return 'Android hasn’t provided a position yet. Settings → Location check shows what your phone reports.';
  return 'Your device couldn’t provide a location.';
}
