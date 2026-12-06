// Search, place-detail and routing proxy for the Atlas server.
// The browser talks only to the Atlas server; this module talks to the OpenStreetMap services,
// so their operators see this server's IP address instead of the user's. Nothing here is logged.
//
// Search:  Photon, which supports search-as-you-type. Fair-use public instance.
// Details: Nominatim /lookup. Its policy forbids autocomplete, allows at most 1 request per second
//          and requires an identifying User-Agent, all enforced here.
// Routing: Valhalla on the FOSSGIS public server. Fair use, 1 request per second here.
// Request building and response parsing are shared with the app's direct mode (public/geo-core.js).
'use strict';

const G = require('./public/geo-core.js');

const BASE = {
  photon: process.env.PHOTON_URL || G.DEFAULTS.photon,
  nominatim: process.env.NOMINATIM_URL || G.DEFAULTS.nominatim,
  valhalla: process.env.VALHALLA_URL || G.DEFAULTS.valhalla,
};
const USER_AGENT = 'Atlas-privacy-map/0.5 (self-hosted' + (process.env.ATLAS_CONTACT ? '; ' + process.env.ATLAS_CONTACT : '') + ')';

const searchCache = new G.Cache(500, 10 * 60 * 1000);
const placeCache = new G.Cache(500, 30 * 60 * 1000);
const routeCache = new G.Cache(200, 5 * 60 * 1000);
const nominatimQueue = G.makeQueue(1100, 8);
const valhallaQueue = G.makeQueue(1000, 6);

async function getJson(url, service, timeoutMs = 8000) {
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new G.GeoError(504, 'upstream_unreachable');
  }
  if (!res.ok) throw G.upstreamStatus(res.status, service);
  return res.json();
}

async function search(params) {
  const url = G.searchUrl(BASE.photon, params.get('q'), params.get('lat'), params.get('lon'),
    params.get('near') === '1', params.get('tag') || null, params.get('lang'));
  const cached = searchCache.get(url);
  if (cached) return cached;
  const out = G.normalizeSearch(await getJson(url, 'search'));
  searchCache.set(url, out);
  return out;
}

async function reverse(params) {
  const url = G.reverseUrl(BASE.photon, params.get('lat'), params.get('lon'), params.get('lang'));
  const cached = searchCache.get(url);
  if (cached) return cached;
  const out = G.normalizeSearch(await getJson(url, 'search'));
  searchCache.set(url, out);
  return out;
}

async function place(params) {
  const osm = String(params.get('osm') || '');
  const lang = params.get('lang');
  const url = G.placeUrl(BASE.nominatim, osm, lang);
  const cached = placeCache.get(url);
  if (cached) return cached;
  const out = G.normalizePlace(await nominatimQueue(() => getJson(url, 'place')), osm);
  placeCache.set(url, out);
  return out;
}

async function route(params) {
  const req = G.routeRequest(BASE.valhalla, {
    from: params.get('from'), to: params.get('to'), mode: params.get('mode') || 'drive',
    units: params.get('units'), lang: params.get('lang'), heading: params.get('heading'),
    avoid: params.get('avoid') || '',
  });
  const cached = routeCache.get(req.key);
  if (cached) return cached;
  const out = G.normalizeRoute(await valhallaQueue(() => getJson(req.url, 'route', 15000)), req.miles);
  routeCache.set(req.key, out);
  return out;
}

module.exports = {
  search, reverse, place, route,
  decodePolyline6: G.decodePolyline6, HttpError: G.GeoError, USER_AGENT,
};
