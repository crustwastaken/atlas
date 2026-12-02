// Tests for public/links.js against the link formats Atlas is expected to open.
'use strict';
const assert = require('assert');
const { parse } = require('../public/links.js');

const cases = [
  // geo: links
  ['geo:25.2048,55.2708', { type: 'place', lat: 25.2048, lng: 55.2708, name: null }],
  ['geo:0,0?q=25.2048,55.2708(Burj%20Khalifa)', { type: 'place', lat: 25.2048, lng: 55.2708, name: 'Burj Khalifa' }],
  ['geo:0,0?q=1600+Amphitheatre+Parkway', { type: 'query', query: '1600 Amphitheatre Parkway', near: null }],
  ['geo:51.5,-0.12?q=coffee', { type: 'query', query: 'coffee', near: { lat: 51.5, lng: -0.12 } }],
  ['geo:0,0', null],
  // google.navigation:
  ['google.navigation:q=25.2048,55.2708&mode=w', { type: 'directions', to: { lat: 25.2048, lng: 55.2708, name: null }, mode: 'walk' }],
  ['google.navigation:q=Dubai+Mall', { type: 'directions', to: { query: 'Dubai Mall' }, mode: null }],
  // Google Maps place / search / directions URLs
  ['https://www.google.com/maps/place/Dubai+Mall/@25.1975,55.2744,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d25.1972!4d55.2796',
    { type: 'place', lat: 25.1972, lng: 55.2796, name: 'Dubai Mall' }],
  ['https://www.google.com/maps/place/25%C2%B011\'50.0%22N/@25.1972,55.2796,17z', { type: 'place', lat: 25.1972, lng: 55.2796, name: '25°11\'50.0"N' }],
  ['https://www.google.com/maps/search/coffee+shops/@51.5,-0.12,15z', { type: 'query', query: 'coffee shops', near: { lat: 51.5, lng: -0.12 } }],
  ['https://www.google.com/maps/dir/Home/Dubai+Mall/@25.2,55.27,13z/data=!4m2!4m1!3e2',
    { type: 'directions', to: { query: 'Dubai Mall' }, mode: 'walk' }],
  ['https://www.google.com/maps/dir/25.1,55.1/25.1972,55.2796/', { type: 'directions', to: { lat: 25.1972, lng: 55.2796, name: null }, mode: null }],
  ['https://www.google.com/maps/dir/?api=1&destination=25.1972,55.2796&travelmode=bicycling',
    { type: 'directions', to: { lat: 25.1972, lng: 55.2796, name: null }, mode: 'cycle' }],
  ['https://www.google.com/maps/search/?api=1&query=Louvre', { type: 'query', query: 'Louvre', near: null }],
  ['https://www.google.com/maps/search/?api=1&query=48.8606,2.3376', { type: 'place', lat: 48.8606, lng: 2.3376, name: null }],
  ['https://maps.google.com/?q=48.8606,2.3376', { type: 'place', lat: 48.8606, lng: 2.3376, name: null }],
  ['https://maps.google.com/maps?q=Eiffel+Tower', { type: 'query', query: 'Eiffel Tower', near: null }],
  ['https://maps.google.com/maps?saddr=Here&daddr=48.8584,2.2945&dirflg=w', { type: 'directions', to: { lat: 48.8584, lng: 2.2945, name: null }, mode: 'walk' }],
  ['https://www.google.co.uk/maps/@51.5072,-0.1276,14z', { type: 'place', lat: 51.5072, lng: -0.1276, name: null }],
  // Short links and shared text
  ['https://maps.app.goo.gl/AbC123xyz', { type: 'short', url: 'https://maps.app.goo.gl/AbC123xyz', label: null }],
  ['Dubai Mall\nFinancial Centre Rd - Dubai\nhttps://maps.app.goo.gl/AbC123xyz',
    { type: 'short', url: 'https://maps.app.goo.gl/AbC123xyz', label: 'Dubai Mall' }],
  ['Meet me here https://www.google.com/maps?q=25.1972,55.2796.', { type: 'place', lat: 25.1972, lng: 55.2796, name: 'Meet me here' }],
  ['25.1972, 55.2796', { type: 'place', lat: 25.1972, lng: 55.2796, name: null }],
  // Not map links
  ['https://example.com/maps/place/x', null],
  ['just some text', null],
  ['javascript:alert(1)', null],
];

let failed = 0;
for (const [input, expected] of cases) {
  try {
    assert.deepStrictEqual(parse(input), expected);
  } catch (e) {
    failed++;
    console.error(`FAIL ${JSON.stringify(input)}\n  got      ${JSON.stringify(parse(input))}\n  expected ${JSON.stringify(expected)}`);
  }
}
if (failed) { console.error(`${failed} of ${cases.length} link cases failed`); process.exit(1); }
console.log(`links test passed (${cases.length} cases)`);
