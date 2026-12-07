// Records the Atlas promo video: a scripted, captioned demo of the web build in a phone-sized
// screen, with simulated GPS. Output: promo/out/atlas-promo.mp4 (1080x1920, 30 fps, no audio).
//
//   cd promo && npm install && npm run record
//
// Not part of the app. Uses the live map, search and routing services, like the app does.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const puppeteer = require('puppeteer');
const ffmpeg = require('ffmpeg-static');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
const FRAMES = path.join(OUT, 'frames');
const PORT = 5180;
const HEADLESS = process.env.HEADFUL ? false : 'new';
const W = 360; const H = 640; const SCALE = 3; // 1080 x 1920

// Demo scene: start in Business Bay, Dubai; the destination is The Dubai Mall.
const START = { lng: 55.2665, lat: 25.1868 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.rmSync(FRAMES, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });

  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  await sleep(800);

  const browser = await puppeteer.launch({
    headless: HEADLESS,
    defaultViewport: null,
    args: [`--window-size=${W + 20},${H + 140}`, '--hide-scrollbars', '--disable-features=Translate', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: W, height: H, deviceScaleFactor: SCALE, isMobile: true, hasTouch: true });
    await page.evaluateOnNewDocument(setupPage, START);
    page.on('pageerror', (e) => console.error('page error:', e.message));

    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle2' });
    await page.evaluate(() => new Promise((r) => ((typeof mapReady !== 'undefined' && mapReady) ? r() : map.once('idle', r))));
    await sleep(1500);

    // ---- record ----
    const cdp = await page.createCDPSession();
    const frames = [];
    cdp.on('Page.screencastFrame', async (f) => {
      frames.push({ ts: f.metadata.timestamp, data: f.data });
      try { await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch { /* closing */ }
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W * SCALE, maxHeight: H * SCALE, everyNthFrame: 1 });

    await page.evaluate(() => promo.run()); // the whole scripted demo runs in the page

    await sleep(300);
    await cdp.send('Page.stopScreencast');
    console.log(`captured ${frames.length} frames over ${(frames[frames.length - 1].ts - frames[0].ts).toFixed(1)} s`);
    await encode(frames);
  } finally {
    await browser.close();
    server.kill();
  }
}

// Variable-rate screencast frames -> constant 30 fps H.264 MP4.
async function encode(frames) {
  const list = [];
  frames.forEach((f, i) => {
    const file = path.join(FRAMES, `f${String(i).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    const next = frames[i + 1];
    const dur = next ? Math.max(0.001, next.ts - f.ts) : 1.0;
    list.push(`file '${file.replace(/\\/g, '/')}'`, `duration ${dur.toFixed(4)}`);
  });
  list.push(`file '${path.join(FRAMES, `f${String(frames.length - 1).padStart(5, '0')}.jpg`).replace(/\\/g, '/')}'`);
  const listFile = path.join(OUT, 'frames.txt');
  fs.writeFileSync(listFile, list.join('\n'));
  const out = path.join(OUT, 'atlas-promo.mp4');
  const r = spawnSync(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-vf', `scale=${W * SCALE}:${H * SCALE}:flags=lanczos,fps=30,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-movflags', '+faststart', out], { stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + r.stderr.toString().slice(-800));
  console.log('wrote', out);
}

// ---------------- runs inside the page ----------------
function setupPage(start) {
  // Fresh, predictable settings; no update check, metric units, standard map, light theme.
  localStorage.setItem('atlas.prefs.v1', JSON.stringify({
    theme: 'light', layer: 'standard', units: 'km', mode: 'drive', voice: true,
    locateOnStart: true, updateCheck: false, marker: 'arrow', markerColour: '#0b57d0',
    lastView: { lng: start.lng + 0.01, lat: start.lat + 0.006, zoom: 12.6 },
  }));
  // Simulated GPS.
  const watchers = [];
  let here = { ...start };
  const pos = (heading, speed) => ({ coords: { latitude: here.lat, longitude: here.lng, accuracy: 6, heading, speed }, timestamp: Date.now() });
  navigator.geolocation.getCurrentPosition = (ok) => setTimeout(() => ok(pos(null, 0)), 60);
  navigator.geolocation.watchPosition = (ok) => { watchers.push(ok); setTimeout(() => ok(pos(null, 0)), 400); return watchers.length; };
  navigator.geolocation.clearWatch = () => {};
  window.speechSynthesis && (window.speechSynthesis.speak = () => {});

  window.promo = {
    move(lng, lat, heading, speed) { here = { lng, lat }; watchers.forEach((cb) => cb(pos(heading, speed))); },
  };

  window.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = `
      .promo-cap { position: fixed; z-index: 50; left: 50%; top: 31%; transform: translate(-50%, 12px); opacity: 0;
        width: max-content; max-width: 84vw; padding: 10px 18px; border-radius: 14px; text-align: center;
        background: rgba(10, 18, 40, .82); color: #fff; font: 800 21px/1.25 system-ui, sans-serif;
        letter-spacing: -.01em; box-shadow: 0 6px 24px rgba(0,0,0,.35); transition: opacity .35s, transform .35s; }
      .promo-cap.on { opacity: 1; transform: translate(-50%, 0); }
      .promo-cap small { display: block; margin-top: 3px; font: 600 13px/1.3 system-ui, sans-serif; opacity: .85; }
      .promo-card { position: fixed; inset: 0; z-index: 60; display: grid; place-content: center; gap: 14px; text-align: center;
        background: linear-gradient(160deg, #0b57d0 0%, #0a2a6b 100%); color: #fff; opacity: 0; transition: opacity .5s; }
      .promo-card.on { opacity: 1; }
      .promo-card .logo { width: 84px; height: 84px; margin: 0 auto; border-radius: 22px; background: rgba(255,255,255,.14);
        display: grid; place-items: center; }
      .promo-card h1 { margin: 0; font: 900 46px/1 system-ui, sans-serif; letter-spacing: -.03em; }
      .promo-card p { margin: 0 28px; font: 700 18px/1.35 system-ui, sans-serif; }
      .promo-card .small { font: 600 13px/1.4 system-ui, sans-serif; opacity: .85; }
      .promo-card .pill { display: inline-block; margin-top: 4px; padding: 7px 14px; border-radius: 999px; background: #fff; color: #0b57d0;
        font: 800 14px/1 system-ui, sans-serif; }`;
    document.head.append(style);
  });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const arrow = '<svg viewBox="0 0 24 24" width="48" height="48"><path fill="#fff" d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z"/></svg>';
  let capEl = null;
  // top: where the caption sits (fraction of the screen height), chosen per scene to keep the
  // action visible: between the nav banner and the marker, or above the bottom sheet.
  async function caption(text, sub, top = 0.2) {
    if (!capEl) { capEl = document.createElement('div'); capEl.className = 'promo-cap'; document.body.append(capEl); }
    capEl.classList.remove('on'); await sleep(200);
    capEl.style.top = `${Math.round(top * 100)}%`;
    capEl.innerHTML = ''; capEl.append(text); if (sub) { const s = document.createElement('small'); s.textContent = sub; capEl.append(s); }
    capEl.classList.add('on');
  }
  const idle = (ms = 8000) => new Promise((r) => { const t = setTimeout(r, ms); map.once('idle', () => { clearTimeout(t); r(); }); });
  async function hideCaption() { if (capEl) capEl.classList.remove('on'); await sleep(250); }
  function card(html) { const c = document.createElement('div'); c.className = 'promo-card'; c.innerHTML = html; document.body.append(c); return c; }
  async function type(input, text) {
    for (const ch of text) { input.value += ch; input.dispatchEvent(new Event('input', { bubbles: true })); await sleep(110); }
  }

  window.promo.run = async function run() {
    // 0. Intro card over the map.
    const intro = card(`<div class="logo">${arrow}</div><h1>Atlas</h1><p>The Google Maps feel.<br>Without Google.</p>`);
    await sleep(60); intro.classList.add('on'); await sleep(2600);
    intro.classList.remove('on'); await sleep(500); intro.remove();

    // 1. Map opens at your location.
    await caption('No ads. No account.', 'No tracking. Just maps.');
    await sleep(2600);

    // 2. Search, nearest first.
    await caption('Search what’s near you');
    await sleep(900);
    search.open(); await sleep(400);
    await type(search.input, 'Dubai Mall');
    search.lastQuery = ''; await search.run('Dubai Mall');
    await hideCaption(); await sleep(1500);
    const pick = [...document.querySelectorAll('#search-results li > button')].find((b) => /^The Dubai Mall/.test(b.innerText))
      || document.querySelector('#search-results li > button');
    pick.click();

    // 3. Place card with details (caption in the map area above the card).
    for (let i = 0; i < 30 && !/Hours|Phone|Website/.test(document.getElementById('sheet-body').innerText); i++) await sleep(150);
    await caption('Real place details', 'Hours, phone, website, access', 0.17);
    await sleep(2600);

    // 4. Directions with arrival times: wait until the routes are on screen first.
    await hideCaption();
    const dirBtn = [...document.querySelectorAll('#sheet-body .chip')].find((b) => b.textContent.includes('Directions'));
    dirBtn.click();
    for (let i = 0; i < 60 && !(typeof dir !== 'undefined' && dir.routes.length); i++) await sleep(150);
    await idle(4000);
    await caption('Routes with arrival times', null, 0.17);
    await sleep(2600);

    // 5. Live navigation: drive along the route with the travelled part turning grey.
    await hideCaption();
    startNavigation(); await sleep(700);
    await caption('Live navigation', 'Turn-by-turn voice guidance · rerouting', 0.64);
    await drive(0, 0.55, 6200);

    // 6. Satellite view while driving: a short transition card covers the imagery loading.
    await hideCaption();
    const wipe = card('<h1 style="font-size:34px">Satellite view</h1><p class="small">Optional · free imagery or your own MapTiler key</p>');
    wipe.style.transition = 'opacity .35s';
    await sleep(30); wipe.classList.add('on'); await sleep(380);
    nav.following = false;
    prefs.layer = 'satellite'; savePrefs(); updateMapStyle();
    map.jumpTo({ center: nav.lastFix ? nav.lastFix.p : map.getCenter(), zoom: 14.8, pitch: 30 });
    await sleep(300); await idle(8000); await sleep(300);
    wipe.classList.remove('on'); await sleep(400); wipe.remove();
    await drive(0.55, 0.8, 3400, false);

    // 7. End card.
    const end = card(`<div class="logo">${arrow}</div><h1>Atlas</h1><p>Free &amp; open-source maps for Android</p>
      <p class="small">No ads · No account · No tracking · OpenStreetMap</p>
      <div><span class="pill">github.com/crustwastaken/atlas</span></div>`);
    await sleep(60); end.classList.add('on'); await sleep(3600);
  };

  // Moves the simulated GPS along the current navigation route from fraction a to b of its length.
  async function drive(a, b, ms, follow = true) {
    const coords = nav.route.coords; const cum = nav.cum; const total = cum[cum.length - 1];
    const steps = Math.round(ms / 140);
    for (let s = 0; s <= steps; s++) {
      const d = total * (a + (b - a) * (s / steps));
      let i = cum.findIndex((c) => c >= d); if (i <= 0) i = 1;
      const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
      const p = [coords[i - 1][0] + t * (coords[i][0] - coords[i - 1][0]), coords[i - 1][1] + t * (coords[i][1] - coords[i - 1][1])];
      const rad = Math.PI / 180;
      const y = Math.sin((coords[i][0] - coords[i - 1][0]) * rad) * Math.cos(coords[i][1] * rad);
      const x = Math.cos(coords[i - 1][1] * rad) * Math.sin(coords[i][1] * rad)
        - Math.sin(coords[i - 1][1] * rad) * Math.cos(coords[i][1] * rad) * Math.cos((coords[i][0] - coords[i - 1][0]) * rad);
      const heading = (Math.atan2(y, x) / rad + 360) % 360;
      if (!follow) nav.following = false;
      window.promo.move(p[0], p[1], heading, 14);
      await sleep(140);
    }
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
