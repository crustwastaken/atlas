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
  // near: only look inside a box of about ±25 km around lat/lon (Photon's own location bias is
  // weak, so a plain "park" search returns name matches from anywhere).
  var NEAR_DEG = 0.25;
  // tag (optional): an OSM key:value such as leisure:park, to search for a kind of place.
  // Name language: Photon supports en, de, fr and it; anything else gets the local names (e.g.
  // Arabic in the UAE). Nominatim accepts any two-letter language.
  function photonLang(lang) {
    var l = String(lang || '').slice(0, 2).toLowerCase();
    return ['en', 'de', 'fr', 'it'].indexOf(l) >= 0 ? l : null;
  }
  function nominatimLang(lang) {
    var l = String(lang || '').slice(0, 2).toLowerCase();
    return /^[a-z]{2}$/.test(l) ? l : null;
  }

  function searchUrl(base, q, lat, lon, near, tag, lang) {
    q = String(q || '').trim();
    if (q.length < 2 || q.length > 200) throw new GeoError(400, 'bad_query');
    var la = coarse(lat, 90); var lo = coarse(lon, 180);
    var params = new URLSearchParams({ q: q, limit: near ? '12' : '8' });
    if (tag) {
      if (!TAG_OK.test(tag)) throw new GeoError(400, 'bad_tag');
      params.set('osm_tag', tag);
    }
    if (photonLang(lang)) params.set('lang', photonLang(lang));
    if (la !== null && lo !== null) {
      params.set('lat', String(la)); params.set('lon', String(lo));
      if (near) {
        params.set('bbox', [lo - NEAR_DEG, la - NEAR_DEG, lo + NEAR_DEG, la + NEAR_DEG]
          .map(function (n) { return n.toFixed(2); }).join(','));
      }
    }
    return trimBase(base || DEFAULTS.photon) + '/api/?' + params.toString();
  }

  // Searching for a kind of place ("park", "petrol") should find that kind of place nearby, not
  // anything with the word in its name ("Park View" cafés). Word -> OSM tag and search text.
  var TAG_OK = /^[a-z_]+:[a-z_]+$/;
  var CATEGORIES = [
    [/^(parks?|gardens?)$/, 'leisure:park', 'park'],
    [/^(restaurants?|food)$/, 'amenity:restaurant', 'restaurant'],
    [/^(cafes?|caf[eé]s?|coffee|coffee shops?)$/, 'amenity:cafe', 'cafe'],
    [/^(petrol|fuel|gas|petrol stations?|gas stations?|fuel stations?)$/, 'amenity:fuel', 'petrol'],
    [/^(pharmacy|pharmacies|chemists?)$/, 'amenity:pharmacy', 'pharmacy'],
    [/^(hospitals?)$/, 'amenity:hospital', 'hospital'],
    [/^(clinics?)$/, 'amenity:clinic', 'clinic'],
    [/^(mosques?|masjids?)$/, 'amenity:place_of_worship', 'mosque'],
    [/^(supermarkets?|grocery|groceries)$/, 'shop:supermarket', 'supermarket'],
    [/^(atms?|cash machines?)$/, 'amenity:atm', 'atm'],
    [/^(banks?)$/, 'amenity:bank', 'bank'],
    [/^(hotels?)$/, 'tourism:hotel', 'hotel'],
    [/^(parking|car parks?)$/, 'amenity:parking', 'parking'],
    [/^(schools?)$/, 'amenity:school', 'school'],
    [/^(malls?|shopping centres?|shopping centers?)$/, 'shop:mall', 'mall'],
  ];
  function categoryFor(q) {
    var s = String(q || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ (near me|nearby)$/, '');
    for (var i = 0; i < CATEGORIES.length; i++) if (CATEGORIES[i][0].test(s)) return { tag: CATEGORIES[i][1], q: CATEGORIES[i][2] };
    return null;
  }

  // Does a place name contain every word typed (ignoring case, accents, punctuation and Al/El)?
  // Used to put real matches first; the rest of the results follow, each group nearest first.
  function words(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9؀-ۿ]+/).filter(function (w) { return w && w !== 'al' && w !== 'el' && w !== 'the'; });
  }
  function nameMatches(name, query) {
    var hay = words(name).join(' ');
    var flat = hay.replace(/ /g, '');
    var need = words(query);
    return need.length > 0 && need.every(function (w) { return hay.indexOf(w) >= 0 || flat.indexOf(w) >= 0; });
  }
  // 2: the name contains the words typed, in order ("The Dubai Mall" for "dubai mall");
  // 1: it contains them all in any order ("Grand City Mall Dubai"); 0: neither.
  // 3: the name is exactly what was typed ("The Dubai Mall" for "dubai mall").
  function matchScore(name, query) {
    if (!nameMatches(name, query)) return 0;
    var phrase = words(query).join(' ');
    var hay = words(name).join(' ');
    if (hay === phrase || hay.replace(/ /g, '') === phrase.replace(/ /g, '')) return 3;
    return hay.indexOf(phrase) >= 0 || hay.replace(/ /g, '').indexOf(phrase.replace(/ /g, '')) >= 0 ? 2 : 1;
  }

  // Arabic place names are written many ways in English ("Al Jadah" vs "Aljada"). Returns one
  // alternative spelling to try when a search finds little, or null. Joins "Al"/"El" to the next
  // word and drops a final "h" after "a" ("Jadah" -> "Jada").
  function spellingVariant(q) {
    var v = String(q || '')
      .replace(/\b(?:al|el)[\s-]+([a-z])/gi, function (m, c) { return 'Al' + c.toLowerCase(); })
      .replace(/([a-z]{2,})ah\b/gi, '$1a');
    return v !== q ? v : null;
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
  function reverseUrl(base, lat, lon, lang) {
    var la = Number(lat); var lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) {
      throw new GeoError(400, 'bad_point');
    }
    var params = new URLSearchParams({ lat: la.toFixed(5), lon: lo.toFixed(5), limit: '1' });
    if (photonLang(lang)) params.set('lang', photonLang(lang));
    return trimBase(base || DEFAULTS.photon) + '/reverse?' + params.toString();
  }

  // ---------- place details ----------
  function placeUrl(base, osm, lang) {
    osm = String(osm || '');
    if (!/^[NWR]\d{1,13}$/.test(osm)) throw new GeoError(400, 'bad_id');
    var params = new URLSearchParams({ osm_ids: osm, format: 'jsonv2', addressdetails: '1', extratags: '1' });
    if (nominatimLang(lang)) params.set('accept-language', nominatimLang(lang));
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
  // "tolls,highways" or { tolls: true, ... } -> { tolls, highways, ferries }
  function parseAvoid(v) {
    var list = typeof v === 'string' ? v.split(',') : v && typeof v === 'object'
      ? Object.keys(v).filter(function (k) { return v[k]; }) : [];
    return { tolls: list.indexOf('tolls') >= 0, highways: list.indexOf('highways') >= 0, ferries: list.indexOf('ferries') >= 0 };
  }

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
      // OSRM-style output: adds lane guidance, banner text and timed voice announcements.
      format: 'osrm', banner_instructions: true, voice_instructions: true,
    };
    // Driving only: leave out toll roads, motorways or ferries. Valhalla's exclude_* options do this
    // properly; use_highways=0 alone still used motorways in testing. If there's no way round, it
    // may still return a route through them, and the route summary says so.
    var avoid = parseAvoid(opts.avoid);
    if (mode === 'drive' && (avoid.tolls || avoid.highways || avoid.ferries)) {
      var auto = {};
      if (avoid.tolls) auto.exclude_tolls = true;
      if (avoid.highways) auto.exclude_highways = true;
      if (avoid.ferries) auto.exclude_ferries = true;
      body.costing_options = { auto: auto };
    }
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

  // Valhalla's OSRM-style output (format: 'osrm'): per step it has the maneuver, street name,
  // geometry, voice announcements, banner text and lane guidance. Distances are in metres.
  var TURN_ANGLES = { straight: 0, 'slight right': 45, right: 90, 'sharp right': 135, uturn: 180,
    'sharp left': -135, left: -90, 'slight left': -45 };

  // What to draw for a maneuver: an arrow at an angle, a roundabout with its exit, or a flag.
  function maneuverIconSpec(type, modifier, exit) {
    if (type === 'arrive') return { kind: 'flag' };
    if (/roundabout|rotary/.test(type) && type.indexOf('exit') !== 0) {
      return { kind: 'roundabout', exit: exit || null, angle: TURN_ANGLES[modifier] || 0 };
    }
    return { kind: 'arrow', angle: TURN_ANGLES[modifier] || 0 };
  }

  // Banner "sub" lane components -> [{ dirs: ['left', 'straight'], active: true, use: 'left' }]
  function lanesFrom(step) {
    var banners = (step && step.bannerInstructions) || [];
    for (var i = banners.length - 1; i >= 0; i--) {
      var sub = banners[i].sub;
      var lanes = sub && (sub.components || []).filter(function (c) { return c.type === 'lane'; });
      if (lanes && lanes.length) {
        return lanes.map(function (c) {
          return { dirs: c.directions || [], active: !!c.active, use: c.active_direction || null };
        });
      }
    }
    return null;
  }

  function toRoute(r) {
    var steps = r.legs[0].steps;
    var coords = [];
    var flags = { toll: false, ferry: false, highway: false };
    var maneuvers = steps.map(function (s, j) {
      var pts = decodePolyline6(s.geometry || '');
      var begin = coords.length ? coords.length - 1 : 0;
      for (var k = coords.length ? 1 : 0; k < pts.length; k++) coords.push(pts[k]);
      (s.intersections || []).forEach(function (x) {
        (x.classes || []).forEach(function (c) {
          if (c === 'toll') flags.toll = true;
          if (c === 'ferry') flags.ferry = true;
          if (c === 'motorway') flags.highway = true;
        });
      });
      // Announcements for this maneuver are attached to the step before it.
      var before = j > 0 ? steps[j - 1] : s;
      var voice = (before.voiceInstructions || []).slice().sort(function (a, b) { return a.distanceAlongGeometry - b.distanceAlongGeometry; });
      var m = s.maneuver;
      return {
        icon: maneuverIconSpec(m.type, m.modifier, m.exit),
        kind: m.type,
        modifier: m.modifier || null,
        exit: m.exit || null,
        name: s.name || null,
        ref: s.ref || null,
        text: m.instruction || '',
        alert: j > 0 ? (m.instruction || null) : null,
        pre: (j > 0 && voice.length ? voice[0].announcement : null) || m.instruction || '',
        lanes: j > 0 ? lanesFrom(before) : null,
        distance: Math.round(s.distance || 0),
        duration: Math.round(s.duration || 0),
        begin: begin,
        end: Math.max(begin, coords.length - 1),
      };
    });
    return {
      distance: Math.round(r.distance), duration: Math.round(r.duration),
      toll: flags.toll, ferry: flags.ferry, highway: flags.highway,
      coords: coords, maneuvers: maneuvers,
    };
  }

  function normalizeRoute(data, miles) {
    return { units: miles ? 'mi' : 'km', routes: ((data && data.routes) || []).map(toRoute) };
  }

  // Map an upstream HTTP status to the status Atlas reports.
  function upstreamStatus(status, service) {
    if (service === 'route' && status === 400) return new GeoError(404, 'no_route');
    if (status === 429) return new GeoError(429, 'upstream_rate_limited');
    return new GeoError(502, 'upstream_error');
  }

  return {
    DEFAULTS: DEFAULTS, GeoError: GeoError, Cache: Cache, makeQueue: makeQueue,
    searchUrl: searchUrl, normalizeSearch: normalizeSearch, reverseUrl: reverseUrl, spellingVariant: spellingVariant,
    categoryFor: categoryFor, nameMatches: nameMatches, matchScore: matchScore,
    placeUrl: placeUrl, normalizePlace: normalizePlace,
    routeRequest: routeRequest, normalizeRoute: normalizeRoute, decodePolyline6: decodePolyline6,
    upstreamStatus: upstreamStatus, humanise: humanise,
  };
}));
