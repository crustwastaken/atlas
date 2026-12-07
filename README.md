# Atlas

[![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/crustwastaken/atlas)](https://github.com/crustwastaken/atlas/releases/latest)

A privacy-first map app for Android, built on **OpenStreetMap** data. No ads, no analytics, no accounts. Free and open source under the GPL-3.0.

It comes in two forms from the same code:

- **Android app (APK):** built by GitHub Actions and attached to each GitHub Release. It works on its own, with no server needed.
- **Web version:** a small Node server that serves the app and proxies searches and routes, so the map services never see your IP address.

## Features

- Interactive map with Standard, Bright, Light grey and Night styles, plus light and dark themes.
- Optional satellite view: free 10 m imagery from EOX, or sharp imagery from MapTiler with your own free key (Settings → MapTiler). The same key adds MapTiler's Streets and Outdoor (hills, contours, trails) styles; if MapTiler stops answering, Atlas switches back to the free map.
- Search with autocomplete, nearest results first with distances, kind-of-place searches ("park", "petrol", "pharmacy"), and alternative spellings of Arabic names ("Al Jadah" finds "Aljada"). Names and addresses follow your phone's language. Also place cards with address, opening hours, phone, website, cuisine and wheelchair access.
- Saved places with your own names, such as Home or Work, stored only on your device. Press and hold anywhere on the map to drop a pin and save it.
- Directions for driving, cycling and walking, with up to three route options and a step list. Avoid tolls, motorways or ferries, as defaults in Settings or per trip.
- Opens at your location (can be turned off), or where you last left the map.
- In the Android app: tells you when a new version is out (can be turned off).
- Lane guidance on approach where OpenStreetMap has lane data (well mapped in central Dubai, patchy elsewhere), a "Then" preview of the next turn, roundabout exit numbers and your current speed.
- Street names in English where the map has them (OpenStreetMap's main names in the UAE are Arabic).
- Optional, experimental live traffic with your own [HERE](https://www.here.com) key (Settings → Live traffic): slow roads in yellow, queues in red, drawn over the route options so you can pick the clearer one. Arrival times don't include traffic. HERE's free plan covers 30,000 tiles a month but asks for billing details before issuing a key; Atlas pauses traffic at 25,000 tiles a month so you stay within it. Not yet tested with a real key.
- Live turn-by-turn navigation:
  - an instruction banner and spoken prompts
  - automatic rerouting and arrival detection
  - remaining time and arrival time
  - a map that follows you, with a Re-centre button.
- **In the Android app:** navigation keeps working with the screen off or while you use other apps. A "Navigating" notification shows while GPS is in use. The app also uses native voice and keeps the screen awake.

## Install the Android app

1. Open the repository's **Releases** page and download `atlas-<version>.apk`.
2. On your phone, open the file and allow "Install unknown apps" for your browser or file manager when Android asks.
3. The first time Atlas needs your location, it asks for location access. Choose **While using the app**. During navigation, Android shows a notification while Atlas uses GPS in the background.

> **Can't find your location indoors?** Atlas needs **Google Location Accuracy** for indoor positioning. If it's off, Atlas offers Google's one-tap "turn on" pop-up the first time it looks for you. You can also turn it on in Settings → Location → Location services → Google Location Accuracy, or in Atlas under Settings → Location check. Without it, Android only gives apps GPS, which rarely works indoors.

Updates are installed the same way. They must be signed with the same key, which the release workflow does automatically.

## Build and release (GitHub Actions)

`.github/workflows/android.yml` runs on every push and pull request. It:

1. Runs `npm ci` and `npm test`.
2. Runs `npm run build:web` and `npx cap sync android`.
3. Builds the APK with Gradle (JDK 21 and the Android SDK come preinstalled on GitHub's runners).
4. Uploads the APK as a build artifact.
5. On a `v*` tag (for example `v0.5.0`), publishes a GitHub Release with the signed APK attached.

### One-time setup: signing key

```powershell
npm.cmd run make-keystore
```

This creates `.local/atlas-release.p12` and `.local/github-secrets.txt` (both git-ignored). Add the three values from the text file as repository secrets: `ATLAS_KEYSTORE_BASE64`, `ATLAS_KEYSTORE_PASSWORD` and `ATLAS_KEY_ALIAS`. Then delete the text file.

**Back up `atlas-release.p12` and its password somewhere safe.** If the key is lost, phones can't install updates over the existing app. Users would have to uninstall it first and lose their saved places.

Without the secrets, the workflow builds a debug APK instead. Debug APKs install fine, but each one is signed with a different throwaway key.

### Publish a release

```powershell
git tag v0.5.0
```

```powershell
git push origin v0.5.0
```

### Local Android build (optional)

Building locally needs JDK 21 and the Android SDK, for example from Android Studio. Run `npm.cmd run sync`, then open `android/` in Android Studio.

## Run the web version

```powershell
cd C:\Users\crust\Documents\Atlas
npm.cmd install
node server.js
```

Then open <http://localhost:5173>. `npm.cmd test` runs the server checks. Use `npm.cmd` rather than `npm` if PowerShell blocks scripts.

Browsers only allow GPS on `https://` pages or on `localhost`. To use the web version from a phone, host it behind HTTPS.

## How it's built

| Part | Uses | Notes |
|---|---|---|
| Map display | [MapLibre GL JS](https://maplibre.org) 4.7.1, bundled with the app | Open source (BSD-3) |
| Map tiles and styles | [OpenFreeMap](https://openfreemap.org) | Free, no key, OSM data. Atlas adds its own place-label layer to styles that don't draw places |
| Satellite imagery (optional) | [EOxCloudless](https://cloudless.eox.at) Sentinel-2, or [MapTiler](https://www.maptiler.com) Satellite with your own key | EOX: free for non-commercial use, 10 m per pixel, no key. MapTiler: sharp; its free plan is for personal, non-commercial use and needs your own key, which stays on your device |
| Live traffic (optional) | [HERE](https://www.here.com) Traffic Raster Tile API with your own key | Free plan: 30,000 tiles a month, then pay as you go (billing details required). Atlas counts its own tile requests and pauses traffic at 25,000 a month. Only slow or jammed roads are drawn, refreshed every 3 minutes while on. UAE coverage per HERE: Dubai, Abu Dhabi and Sharjah |
| Search | [Photon](https://photon.komoot.io) | Fair-use public instance. Waits for 3+ characters and a 350 ms pause. Cached for 10 minutes |
| Place details | [Nominatim](https://nominatim.openstreetmap.org) `/lookup` | Only used for one place at a time (its policy forbids autocomplete). Limited to 1 request per second, sent with an identifying User-Agent, cached for 30 minutes |
| Routing | [Valhalla](https://valhalla.github.io/valhalla/) on the FOSSGIS public server | Fair use, not for heavy or commercial use. Limited to 1 request per second, cached for 5 minutes |
| Navigation engine | `public/directions.js` | Matches your position to the route, picks the next instruction, speaks the prompts, and reroutes after 3 poor matches in a row (at most every 10 s) |
| Shared request code | `public/geo-core.js` | Used by both the server proxy (`geo.js`) and the app's direct mode (`public/api.js`) |
| Android shell | [Capacitor](https://capacitorjs.com) 8.6 | Plugins: `background-geolocation` (GPS with screen off during navigation), `text-to-speech`, `keep-awake` |
| Location | `android/.../AtlasLocationPlugin.java`, Atlas's own native plugin | Last known position, then Google Play services fused location (Wi-Fi, masts, GPS), then Android's network/GPS providers. Settings → Location check shows what the phone reports |

The server can use self-hosted services via `PHOTON_URL`, `NOMINATIM_URL` and `VALHALLA_URL`. `ATLAS_CONTACT` adds contact details to the User-Agent, which Nominatim asks heavier users to include.

### Known limits

- Place details come from OSM tags and vary by area. There are no photos, ratings or reviews.
- Opening hours are shown as written in OSM. Atlas doesn't work out "open now", because a wrong answer would be misleading.
- There's no street-level imagery.
- Arrival times assume normal conditions. Live traffic (optional, HERE) is shown on the map but doesn't change routes or times: there's no free, open source of traffic data for routing. TomTom and Mapbox were also checked; their terms keep traffic for evaluation or paid licences.
- There are no speed limits or speed camera warnings. Lane guidance depends on OpenStreetMap lane data.
- In the web version, guidance only works while the page is open and the screen is on.
- On Android 13 and later, if notification permission is off, the navigation notification is hidden but GPS keeps working.
- Navigation has been tested with simulated GPS. It hasn't been tested on a real drive or walk yet.
- The free public services have rate limits. Heavy use should go to self-hosted instances.

## Privacy

Atlas has no ads, analytics, accounts or telemetry. Nothing is uploaded except the requests listed here.

**Map tiles:** these always come straight from `tiles.openfreemap.org`, which sees your IP address and the map areas you view.

**Satellite view (only when you choose it):** imagery comes straight from EOX (`tiles.maps.eox.at`), or from MapTiler (`api.maptiler.com`) if you added your own key. That provider sees your IP address and the areas you view, and MapTiler also sees your key. The key is stored only on your device.

**Live traffic (only if you add a HERE key and switch it on):** traffic images come straight from HERE (`traffic.maps.hereapi.com`), which sees your IP address, your key and the areas you view, about every 3 minutes while traffic is on. The key is stored only on your device.

**Search, place details and directions** go to Photon, Nominatim and Valhalla. Those services see:

- your search text
- the map centre rounded to about 1 km, used to rank nearby results
- the OSM ID of each place you open
- the coordinates of each pin you drop, used to look up its address
- the exact start and end of each route
- during guidance, your current position and heading whenever you leave the route and Atlas asks for a new one.

Whether they also see your IP address depends on how you connect:

- **Android app, direct mode (default):** requests go straight from your phone, so these services see your IP address.
- **Android app with your own server:** under Settings → Connection, enter the `https://` address of an Atlas server you run. Requests then go through it, and the services see the server's IP address, not yours.
- **Web version:** requests always go through the Atlas server that serves the page.

**The Atlas server** keeps a short in-memory cache (10–30 minutes) and doesn't log requests. Whoever runs the server could see your searches, so use your own.

**Location:** Atlas asks for permission only when you tap the location button, ask for directions, or start navigating. Your position is used on the device and only sent when routing needs it, as described above. Atlas never stores your location or keeps a history. In the Android app, GPS stays on during navigation, with a notification, until you end it.

**Update check (Android app):** once a day Atlas asks GitHub (`api.github.com`) for the latest version number, unless you turn it off in Settings. GitHub sees your IP address.

**Saved places and settings** stay on your device, including the last map view (so Atlas reopens there). Settings → "Delete saved places and settings" removes them.

**Voice:** spoken directions use your phone's text-to-speech engine.

## How Atlas is made

Atlas is designed, tested and maintained by [@crustwastaken](https://github.com/crustwastaken), with Claude (Anthropic's AI) helping to write the code. Every change is reviewed and tested on a real phone before release, and commits written with AI help say so in their history.

## Licence

Atlas is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version**. See [`LICENSE`](LICENSE).

Atlas is distributed in the hope that it will be useful, but **without any warranty**; without even the implied warranty of merchantability or fitness for a particular purpose. Don't rely on it as your only means of navigation, and always follow road signs and local conditions.

**Additional permission (GNU GPL version 3, section 7):** if you modify Atlas, or any covered work, by linking or combining it with Google Play services libraries (or a modified version of those libraries), containing parts covered by the terms of their licence, the licensors of Atlas grant you additional permission to convey the resulting work. The Android builds published here use Google Play services Location; the rest of Atlas does not depend on it.

Third-party components and their licences are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), and in the app under Settings → Open-source licences.

## Attribution

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), tiles by OpenFreeMap / OpenMapTiles. The attribution control on the map must stay visible.
