# Tests

`npm install` once (and `npx playwright install chromium` if Chromium is missing), then:

- `node tests/run-all.js` runs every test file here.
- `node tests/run-all.js boot pitch` runs just those.

Each test file exports one async function that throws on failure. `lib.js` has `open()`, which loads
`index.html?test=1` in Chromium, waits for `WP.debug` and collects page errors.

Sound is tested without speakers: `WP.debug.render(song, script)` runs the same DSP code offline
(OfflineAudioContext or the plain-JS renderer) and returns samples plus measurements, so pitch, formants,
clicks and timing can be checked as numbers. Screenshots: save `WP.debug.shot()` (PNG data URL) to a temp
folder outside the repo and look at it.
