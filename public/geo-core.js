// Atlas geo core — shared by the Node server (geo.js) and the app's direct mode (api.js).
// Builds requests for Photon (search), Nominatim (place details) and Valhalla (routing), and turns
// their responses into the small shapes the UI uses. ES2017, no dependencies, no I/O.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AtlasGeo = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULTS = {
    photon: 'https://photon.komoot.io',
    nominatim: 'https://nominatim.openstreetmap.org',
    valhalla: 'https://valhalla1.openstreetmap.de',
  };

  class GeoError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  class Cache {
    constructor(max, ttlMs) { this.max = max; this.ttl = ttlMs; this.map = new Map(); }
    get(key) {
      var hit = this.map.get(key);
      if (!hit) return undefined;
      if (hit.exp < Date.now()) { this.map.delete(key); return undefined; }
      this.map.delete(key); this.map.set(key, hit);
      return hit.value;
    }
    set(key, value) {
      this.map.set(key, { value: value, exp: Date.now() + this.ttl });
      if (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
    }
  }

  // One task at a time, at least `gapMs` apart, with a short queue (public-server usage policies).
  function makeQueue(gapMs, maxPending) {
    var chain = Promise.resolve();
    var last = 0;
    var pending = 0;
    return function (task) {
      if (pending >= maxPending) return Promise.reject(new GeoError(503, 'busy'));
      pending++;
      var run = chain.then(function () {
        var wait = last + gapMs - Date.now();
        return (wait > 0 ? new Promise(function (r) { setTimeout(r, wait); }) : Promise.resolve()).then(function () {
          last = Date.now();
          return task();
        });
      }).finally(function () { pending--; });
      chain = run.catch(function () {});
      return run;
    };
  }

  var trimBase = function (u) { return String(u).replace(/\/$/, ''); };
  var humanise = function (s) { return s ? String(s).replace(/_/g, ' ').replace(/^\w/, function (c) { return c.toUpperCase(); }) : ''; };
  var join = function (parts, sep) { return parts.filter(Boolean).join(sep === undefined ? ', ' : sep); };
  var safeUrl = function (u) { return typeof u === 'string' && /^https?:\/\/[^\s]+$/i.test(u) ? u : null; };

  function coarse(v, limit) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) > limit) return null;
    return Math.round(n * 100) / 100; // ~1 km: enough to rank nearby results
  }

  // ---------- search ----------
  function searchUrl(base, q, lat, lon) {
    q = String(q || '').trim();
    if (q.length < 2 || q.length > 200) throw new GeoError(400, 'bad_query');
    var la = coarse(lat, 90); var lo = coarse(lon, 180);
    var params = new URLSearchParams({ q: q, limit: '8' });
    if (la !== null && lo !== null) { params.set('lat', String(la)); params.set('lon', String(lo)); }
    return trimBase(base || DEFAULTS.photon) + '/api/?' + params.toString();
  }

  function normalizeSearch(data) {
    var results = ((data && data.features) || []).map(function (f) {
      var p = f.properties || {};
      var c = (f.geometry && f.geometry.coordinates) || [];
      if (!Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !p.osm_type || !p.osm_id) return null;
      var street = join([p.housenumber, p.street], ' ');
      var name = p.name || street || p.city || 'Unnamed place';
      return {
        osm: p.osm_type + p.osm_id,
        name: name,
        category: humanise(p.osm_value || p.type),
        address: join([name === street ? null : street, p.district || p.locality, p.city, p.country]),
        lng: c[0], lat: c[1],
      };
    }).filter(Boolean);
    return { results: results };
  }

  // ---------- reverse lookup (coordinates -> nearest address) ----------
  function reverseUrl(base, lat, lon) {
    var la = Number(lat); var lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) {
      throw new GeoError(400, 'bad_point');
    }
    var params = new URLSearchParams({ lat: la.toFixed(5), lon: lo.toFixed(5), limit: '1' });
    return trimBase(base || DEFAULTS.photon) + '/reverse?' + params.toString();
  }

  // ---------- place details ----------
  function placeUrl(base, osm) {
    osm = String(osm || '');
    if (!/^[NWR]\d{1,13}$/.test(osm)) throw new GeoError(400, 'bad_id');
    var params = new URLSearchParams({ osm_ids: osm, format: 'jsonv2', addressdetails: '1', extratags: '1' });
    return trimBase(base || DEFAULTS.nominatim) + '/lookup?' + params.toString();
  }

  function normalizePlace(data, osm) {
    var r = Array.isArray(data) ? data[0] : null;
    if (!r) throw new GeoError(404, 'not_found');
    var a = r.address || {};
    var t = r.extratags || {};
    return {
      osm: osm,
      name: r.name || null,
      category: humanise(r.type),
      address: join([
        join([a.house_number, a.road], ' '),
        a.suburb || a.quarter || a.neighbourhood,
        a.city || a.town || a.village,
        a.postcode,
      ]),
      lng: Number(r.lon), lat: Number(r.lat),
      hours: t.opening_hours || null,
      phone: t.phone || t['contact:phone'] || null,
      website: safeUrl(t.website || t['contact:website'] || t.url),
      cuisine: t.cuisine ? t.cuisine.split(';').map(humanise).join(', ') : null,
      wheelchair: t.wheelchair || null,
    };
  }

  // ---------- routing ----------
  var COSTING = { drive: 'auto', cycle: 'bicycle', walk: 'pedestrian' };
  var LANGS = ['en-GB', 'en-US'];

  function parsePoint(v) {
    var m = /^(-?\d{1,3}(?:\.\d{1,7})?),(-?\d{1,2}(?:\.\d{1,7})?)$/.exec(String(v || ''));
    if (!m) return null;
    var lng = Number(m[1]); var lat = Number(m[2]);
    return Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? { lng: lng, lat: lat } : null;
  }

  // opts: { from: 'lng,lat', to: 'lng,lat', mode, units, lang, heading }
  function routeRequest(base, opts) {
    var from = parsePoint(opts.from);
    var to = parsePoint(opts.to);
    var mode = String(opts.mode || 'drive');
    if (!from || !to || !COSTING[mode]) throw new GeoError(400, 'bad_route_request');
    var miles = opts.units === 'mi';
    var lang = LANGS.indexOf(opts.lang) >= 0 ? opts.lang : 'en-GB';
    var h = opts.heading;
    var heading = h !== null && h !== undefined && /^\d{1,3}$/.test(String(h)) && Number(h) < 360 ? Number(h) : null;

    var origin = { lat: from.lat, lon: from.lng };
    if (heading !== null) { origin.heading = heading; origin.heading_tolerance = 60; }
    var body = {
      locations: [origin, { lat: to.lat, lon: to.lng }],
      costing: COSTING[mode],
      alternates: heading === null ? 2 : 0, // no alternatives needed when rerouting mid-trip
      directions_options: { units: miles ? 'miles' : 'kilometers', language: lang },
    };
    var key = JSON.stringify(body);
    return { url: trimBase(base || DEFAULTS.valhalla) + '/route?json=' + encodeURIComponent(key), key: key, miles: miles };
  }

  // Valhalla shapes are Google-style polylines with 6 decimal places.
  function decodePolyline6(str) {
    var coords = [];
    var i = 0; var lat = 0; var lng = 0;
    function next() {
      var result = 0; var shift = 0; var b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      return result & 1 ? ~(result >> 1) : result >> 1;
    }
    while (i < str.length) {
      lat += next(); lng += next();
      coords.push([lng / 1e6, lat / 1e6]);
    }
    return coords;
  }

  function toRoute(trip, factor) {
    var leg = trip.legs[0];
    return {
      distance: Math.round(trip.summary.length * factor),
      duration: Math.round(trip.summary.time),
      toll: !!trip.summary.has_toll, ferry: !!trip.summary.has_ferry, highway: !!trip.summary.has_highway,
      coords: decodePolyline6(leg.shape),
      maneuvers: leg.maneuvers.map(function (m) {
        return {
          type: m.type,
          text: m.instruction,
          alert: m.verbal_transition_alert_instruction || null,
          pre: m.verbal_pre_transition_instruction || m.instruction,
          distance: Math.round(m.length * factor),
          duration: Math.round(m.time),
          begin: m.begin_shape_index,
          end: m.end_shape_index,
        };
      }),
    };
  }

  function normalizeRoute(data, miles) {
    var factor = miles ? 1609.344 : 1000;
    var trips = [data.trip].concat((data.alternates || []).map(function (a) { return a.trip; })).filter(Boolean);
    return { units: miles ? 'mi' : 'km', routes: trips.map(function (t) { return toRoute(t, factor); }) };
  }

  // Map an upstream HTTP status to the status Atlas reports.
  function upstreamStatus(status, service) {
    if (service === 'route' && status === 400) return new GeoError(404, 'no_route');
    if (status === 429) return new GeoError(429, 'upstream_rate_limited');
    return new GeoError(502, 'upstream_error');
  }

  return {
    DEFAULTS: DEFAULTS, GeoError: GeoError, Cache: Cache, makeQueue: makeQueue,
    searchUrl: searchUrl, normalizeSearch: normalizeSearch, reverseUrl: reverseUrl,
    placeUrl: placeUrl, normalizePlace: normalizePlace,
    routeRequest: routeRequest, normalizeRoute: normalizeRoute, decodePolyline6: decodePolyline6,
    upstreamStatus: upstreamStatus, humanise: humanise,
  };
}));
