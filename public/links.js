// Atlas link parser: turns geo: links, google.navigation: links, Google Maps URLs and text shared
// from other apps into something Atlas can open. Pure functions, no I/O (tested in test/links.test.js).
//
// Result shapes:
//   { type: 'place', lat, lng, name }                    a point, optionally named
//   { type: 'query', query, near: {lat,lng}|null }       something to search for
//   { type: 'directions', to: {lat,lng,name}|{query}, mode: 'drive'|'walk'|'cycle'|null }
//   { type: 'short', url, label }                        Google short link; must be expanded first
//   null                                                 nothing Atlas can use
//
// Google's URL formats are undocumented and change over time, so this is best effort.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AtlasLinkParser = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var GOOGLE_HOSTS = /^(www\.)?google\.[a-z.]+$|^maps\.google\.[a-z.]+$/i;
  var SHORT_HOSTS = /^(maps\.app\.goo\.gl|goo\.gl)$/i;
  var COORDS = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

  function coords(text) {
    var m = COORDS.exec(String(text || ''));
    if (!m) return null;
    var lat = Number(m[1]); var lng = Number(m[2]);
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat: lat, lng: lng };
  }
  function decode(s) {
    try { return decodeURIComponent(String(s).replace(/\+/g, ' ')).trim(); } catch (e) { return String(s).trim(); }
  }
  function modeFrom(value) {
    var v = String(value || '').toLowerCase();
    if (/^(d|driving|drive|car|0)$/.test(v)) return 'drive';
    if (/^(w|walking|walk|2)$/.test(v)) return 'walk';
    if (/^(b|bicycling|bicycle|cycling|bike|1)$/.test(v)) return 'cycle';
    return null; // transit and unknown modes: let the user pick
  }
  // "Somewhere" -> { lat, lng, name } or { query }
  function target(text, name) {
    var c = coords(text);
    if (c) return { lat: c.lat, lng: c.lng, name: name || null };
    var q = decode(text);
    return q ? { query: q } : null;
  }

  // geo:lat,lng  geo:lat,lng?q=lat,lng(Label)  geo:0,0?q=some+address
  function parseGeo(uri) {
    var m = /^geo:([^?;]*)[^?]*(?:\?(.*))?$/i.exec(uri);
    if (!m) return null;
    var params = new URLSearchParams(m[2] || '');
    var q = params.get('q');
    if (q) {
      var labelled = /^\s*(-?[\d.]+\s*,\s*-?[\d.]+)\s*(?:\((.*)\))?\s*$/.exec(q);
      if (labelled && coords(labelled[1])) {
        var c = coords(labelled[1]);
        return { type: 'place', lat: c.lat, lng: c.lng, name: labelled[2] ? decode(labelled[2]) : null };
      }
      var at = coords(m[1]);
      return { type: 'query', query: decode(q), near: at && (at.lat || at.lng) ? at : null };
    }
    var point = coords(m[1]);
    if (point && (point.lat || point.lng)) return { type: 'place', lat: point.lat, lng: point.lng, name: null };
    return null;
  }

  // google.navigation:q=lat,lng&mode=w   google.navigation:q=Some+Address
  function parseNavigation(uri) {
    var params = new URLSearchParams(uri.replace(/^google\.navigation:/i, ''));
    var to = target(params.get('q') || params.get('ll') || '');
    return to ? { type: 'directions', to: to, mode: modeFrom(params.get('mode')) } : null;
  }

  function parseGoogle(url) {
    var p = url.searchParams;
    var path = url.pathname;
    var segments = path.split('/').filter(Boolean).map(decode);

    // Official "Maps URLs" (api=1)
    if (p.get('api') === '1') {
      if (/\/dir\/?$/.test(path) && p.get('destination')) {
        return { type: 'directions', to: target(p.get('destination')), mode: modeFrom(p.get('travelmode')) };
      }
      if (p.get('query')) {
        var t = target(p.get('query'));
        return t.query ? { type: 'query', query: t.query, near: null } : { type: 'place', lat: t.lat, lng: t.lng, name: null };
      }
      if (p.get('center')) {
        var centre = coords(p.get('center'));
        if (centre) return { type: 'place', lat: centre.lat, lng: centre.lng, name: null };
      }
    }

    // Exact place coordinates in the data blob: !3dLAT!4dLNG (more precise than the map centre)
    var data = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(url.href);
    // Map centre: /@lat,lng,zoom
    var at = /\/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(path);
    var centreAt = at ? { lat: Number(at[1]), lng: Number(at[2]) } : null;

    var i = segments.indexOf('maps');
    var kind = i >= 0 ? segments[i + 1] : null;
    var after = i >= 0 ? segments.slice(i + 2).filter(function (s) { return s[0] !== '@' && !/^data=/.test(s); }) : [];

    // /maps/dir/Origin/Destination/...  (mode from data: !3e0 drive, !3e1 cycle, !3e2 walk)
    if (kind === 'dir' && after.length) {
      var modeMatch = /!3e(\d)/.exec(url.href);
      var dest = target(after[after.length - 1]);
      if (dest) return { type: 'directions', to: dest, mode: modeMatch ? modeFrom(modeMatch[1]) : null };
    }
    // /maps/place/Name/@.../data=...!3d..!4d..
    if (kind === 'place' && after.length) {
      var placeName = after[0];
      var named = coords(placeName);
      if (data) return { type: 'place', lat: Number(data[1]), lng: Number(data[2]), name: named ? null : placeName };
      if (named) return { type: 'place', lat: named.lat, lng: named.lng, name: null };
      if (centreAt) return { type: 'place', lat: centreAt.lat, lng: centreAt.lng, name: placeName };
      return { type: 'query', query: placeName, near: null };
    }
    // /maps/search/Query/@centre
    if (kind === 'search' && after.length) {
      var s = target(after[0]);
      return s.query ? { type: 'query', query: s.query, near: centreAt } : { type: 'place', lat: s.lat, lng: s.lng, name: null };
    }

    // Classic parameters: ?q=  ?daddr=  ?ll=
    if (p.get('daddr')) return { type: 'directions', to: target(p.get('daddr')), mode: modeFrom(p.get('dirflg')) };
    var q = p.get('q') || p.get('query');
    if (q) {
      var qt = target(q);
      return qt.query ? { type: 'query', query: qt.query, near: centreAt } : { type: 'place', lat: qt.lat, lng: qt.lng, name: null };
    }
    var ll = coords(p.get('ll') || '');
    if (ll) return { type: 'place', lat: ll.lat, lng: ll.lng, name: null };
    if (data) return { type: 'place', lat: Number(data[1]), lng: Number(data[2]), name: null };
    if (centreAt) return { type: 'place', lat: centreAt.lat, lng: centreAt.lng, name: null };
    return null;
  }

  function parseUrl(text) {
    var s = String(text || '').trim();
    if (/^geo:/i.test(s)) return parseGeo(s);
    if (/^google\.navigation:/i.test(s)) return parseNavigation(s);
    var url;
    try { url = new URL(s); } catch (e) { return null; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (SHORT_HOSTS.test(url.hostname)) return { type: 'short', url: 'https://' + url.hostname + url.pathname + url.search, label: null };
    if (GOOGLE_HOSTS.test(url.hostname)) return parseGoogle(url);
    return null;
  }

  // A link written inside a sentence picks up trailing punctuation: "see (https://x/y)." Drop full
  // stops and commas, and a closing bracket only when it has no matching opening one.
  function trimTrailing(s) {
    var out = s;
    for (;;) {
      var before = out;
      out = out.replace(/[.,;!?]+$/, '');
      var last = out.slice(-1);
      var open = last === ')' ? '(' : last === ']' ? '[' : null;
      if (open && out.split(open).length - 1 < out.split(last).length - 1) out = out.slice(0, -1);
      if (out === before) return out;
    }
  }

  // Anything Android hands Atlas: a URL, or shared text like "Café Name\n12 Road\nhttps://maps.app.goo.gl/x".
  function parse(input, subject) {
    var text = String(input || '').trim();
    if (!text) return null;
    var found = /(geo:[^\s]+|google\.navigation:[^\s]+|https?:\/\/[^\s]+)/i.exec(text);
    if (!found) {
      var c = coords(text);
      return c ? { type: 'place', lat: c.lat, lng: c.lng, name: subject || null } : null;
    }
    var result = parseUrl(trimTrailing(found[1]));
    if (!result) return null;
    // The first line of shared text is usually the place name.
    var firstLine = text.slice(0, found.index).split('\n').map(function (l) { return l.trim(); }).filter(Boolean)[0]
      || (subject ? String(subject).trim() : null);
    if (firstLine) firstLine = firstLine.replace(/[\s([{:\-–—]+$/, '') || null;
    if (firstLine && /^https?:/i.test(firstLine)) firstLine = null;
    if (firstLine) {
      if (result.type === 'short') result.label = firstLine;
      else if (result.type === 'place' && !result.name) result.name = firstLine;
    }
    return result;
  }

  return { parse: parse, coords: coords };
}));
