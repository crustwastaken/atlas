// Starts the server on a random port and checks static serving, vendor mount and path traversal.
'use strict';
const assert = require('assert');
const { server } = require('../server.js');

server.listen(0, async () => {
  const base = 'http://localhost:' + server.address().port;
  try {
    const home = await fetch(base + '/');
    assert.strictEqual(home.status, 200);
    assert.match(home.headers.get('content-security-policy'), /connect-src 'self' https:\/\/tiles\.openfreemap\.org/);
    assert.strictEqual((await fetch(base + '/vendor/maplibre/maplibre-gl.js')).status, 200);
    assert.strictEqual((await fetch(base + '/app.js')).status, 200);
    const licence = await fetch(base + '/licenses/LICENSE.txt');
    assert.strictEqual(licence.status, 200);
    assert.match(await licence.text(), /GNU GENERAL PUBLIC LICENSE\s+Version 3/);
    assert.strictEqual((await fetch(base + '/licenses/THIRD_PARTY_NOTICES.txt')).status, 200);
    assert.notStrictEqual((await fetch(base + '/%2e%2e/server.js')).status, 200);
    assert.notStrictEqual((await fetch(base + '/vendor/maplibre/%2e%2e/package.json')).status, 200);
    // Input validation happens before any upstream request.
    assert.strictEqual((await fetch(base + '/api/search?q=a')).status, 400);
    assert.strictEqual((await fetch(base + '/api/search?q=' + 'x'.repeat(201))).status, 400);
    assert.strictEqual((await fetch(base + '/api/place?osm=X123')).status, 400);
    assert.strictEqual((await fetch(base + '/api/place?osm=N1;drop')).status, 400);
    assert.strictEqual((await fetch(base + '/api/search?q=test', { method: 'POST' })).status, 405);
    assert.strictEqual((await fetch(base + '/api/reverse?lat=95&lon=0')).status, 400);
    assert.strictEqual((await fetch(base + '/api/reverse?lat=abc&lon=0')).status, 400);
    assert.strictEqual((await fetch(base + '/api/route?from=0,0&to=1,1&mode=fly')).status, 400);
    assert.strictEqual((await fetch(base + '/api/route?from=999,0&to=1,1&mode=walk')).status, 400);
    assert.strictEqual((await fetch(base + '/api/route?from=abc&to=1,1')).status, 400);

    // Polyline6 decoding (Google's reference example, scaled to 6 decimals).
    const { decodePolyline6 } = require('../geo.js');
    assert.deepStrictEqual(decodePolyline6('_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI'),
      [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]);

    // Shared request building: avoid options, nearby search box, spelling variants, version file.
    const G = require('../public/geo-core.js');
    const body = (opts) => JSON.parse(decodeURIComponent(G.routeRequest(null, opts).url.split('json=')[1]));
    const trip = { from: '55.48,25.39', to: '55.14,25.08' };
    assert.deepStrictEqual(body({ ...trip, mode: 'drive', avoid: 'tolls,highways' }).costing_options,
      { auto: { exclude_tolls: true, exclude_highways: true } });
    assert.deepStrictEqual(body({ ...trip, mode: 'drive', avoid: { ferries: true, tolls: false } }).costing_options,
      { auto: { exclude_ferries: true } });
    assert.strictEqual(body({ ...trip, mode: 'drive' }).costing_options, undefined);
    assert.strictEqual(body({ ...trip, mode: 'walk', avoid: 'tolls' }).costing_options, undefined); // driving only
    assert.match(G.searchUrl(null, 'park', '25.3965', '55.48', true), /bbox=55\.23%2C25\.15%2C55\.73%2C25\.65/);
    assert.doesNotMatch(G.searchUrl(null, 'park', '25.3965', '55.48', false), /bbox=/);
    assert.strictEqual(G.spellingVariant('Al Jadah park'), 'Aljada park');
    assert.strictEqual(G.spellingVariant('Dubai Mall'), null);
    assert.match(await (await fetch(base + '/version.js')).text(), /^window\.ATLAS_VERSION = "\d+\.\d+\.\d+";/);
    console.log('server test passed');
  } catch (e) {
    console.error(e); process.exitCode = 1;
  } finally {
    server.close();
  }
});
