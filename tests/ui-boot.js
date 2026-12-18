// UI boots with no page errors from 1280x560 (laptop viewport) up to 1920x1080, panels do not overlap and
// stay on screen, the piano sits fully inside the deck, the start-audio card never covers the NOW/NEXT HUD,
// chip badges are not cut off, high-DPI canvases match their CSS box exactly, the audio LED/card follow the
// engine's 'audio' event, WP.ui.shot() returns a full-UI PNG. Screenshots go to
// /tmp/windpipe-shots/ (outside the repo) for a person to look at; frame time is printed.
const fs = require('fs');
const { open, check } = require('./lib');
const OUT = '/tmp/windpipe-shots';

function overlap(a, b) {
  return a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
}

module.exports = async function () {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [w, h] of [[1280, 560], [1280, 600], [1366, 657], [1440, 760], [1280, 720], [1920, 1080]]) {
    const app = await open({ viewport: { width: w, height: h } });
    const { page, errors } = app;
    try {
      await page.waitForFunction(() => WP.ui && WP.ui.ready && WP.ui.stats.frames > 60, null, { timeout: 8000 });
      const info = await page.evaluate(() => {
        const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return { id, x: b.x, y: b.y, w: b.width, h: b.height }; };
        return {
          rects: ['topbar', 'headPanel', 'readout', 'scopeCanvas', 'specCanvas', 'editor', 'knobs', 'pianoCanvas'].map(r),
          knobs: [...document.querySelectorAll('.knob')].map(k => { const b = k.getBoundingClientRect(); return { id: k.dataset.key, x: b.x, y: b.y, w: b.width, h: b.height }; }),
          chips: document.querySelectorAll('#chips .chip').length,
          words: WP.perform.song.words.length,
          startShown: getComputedStyle(document.getElementById('startAudio')).display !== 'none',
          start: r('startAudio'), hud: r('hud'), deck: r('deck'), chipsBox: r('chips'),
          badges: [...document.querySelectorAll('#chips .chip-flags, #chips .chip.next')].slice(0, 12).map(e => {
            const b = e.classList.contains('chip') ? e.getBoundingClientRect() : e.getBoundingClientRect();
            return { top: e.classList.contains('chip') ? b.top - 6 : b.top, bottom: b.bottom };
          }),
          stats: WP.ui.stats,
          scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight
        };
      });
      for (const r of info.rects.concat(info.knobs)) {
        check(r.w > 20 && r.h > 20, `${w}x${h}: ${r.id} too small ${JSON.stringify(r)}`);
        check(r.x >= 0 && r.y >= 0 && r.x + r.w <= w + 0.5 && r.y + r.h <= h + 0.5, `${w}x${h}: ${r.id} off screen ${JSON.stringify(r)}`);
      }
      const panels = info.rects;
      for (let i = 0; i < panels.length; i++) for (let j = i + 1; j < panels.length; j++) {
        check(!overlap(panels[i], panels[j]), `${w}x${h}: ${panels[i].id} overlaps ${panels[j].id}`);
      }
      for (let i = 0; i < info.knobs.length; i++) for (let j = i + 1; j < info.knobs.length; j++) {
        check(!overlap(info.knobs[i], info.knobs[j]), `${w}x${h}: knob ${info.knobs[i].id} overlaps ${info.knobs[j].id}`);
      }
      check(info.knobs.length === 8, 'eight knobs');
      check(info.chips === info.words && info.words > 0, `chips ${info.chips} for ${info.words} words`);
      check(info.startShown, 'start-audio prompt visible before audio starts');
      check(!overlap(info.start, info.hud), `${w}x${h}: start card covers NOW/NEXT ${JSON.stringify([info.start, info.hud])}`);
      const pr = info.rects.find(r => r.id === 'pianoCanvas'), d = info.deck;
      check(pr.y >= d.y && pr.y + pr.h <= d.y + d.h - 1 + 0.5, `${w}x${h}: piano not inside deck ${JSON.stringify([pr, d])}`);
      check(pr.h >= 30, `${w}x${h}: piano too short (${pr.h} px)`);
      for (const b of info.badges) if (b.bottom < info.chipsBox.y + info.chipsBox.h) {
        check(b.top >= info.chipsBox.y - 0.5, `${w}x${h}: chip badge cut off at the top of the chips area ${JSON.stringify([b, info.chipsBox])}`);
      }
      check(info.scrollW <= w && info.scrollH <= h, `page scrolls: ${info.scrollW}x${info.scrollH}`);
      check(info.stats.avgMs < 6, `UI work per frame too high: ${info.stats.avgMs.toFixed(2)} ms`);
      console.log(`  ${w}x${h}: UI work per frame avg ${info.stats.avgMs.toFixed(2)} ms, max ${info.stats.maxMs.toFixed(2)} ms, ${info.stats.fps.toFixed(0)} fps (headless)`);
      await page.screenshot({ path: `${OUT}/ui-${w}x${h}.png` });
      const url = await page.evaluate(() => WP.debug.shot());
      check(/^data:image\/png;base64,/.test(url) && url.length > 50000, 'shot() returns a PNG of the UI');
      fs.writeFileSync(`${OUT}/ui-shot-${w}x${h}.png`, Buffer.from(url.split(',')[1], 'base64'));
      if (w === 1280 && h === 600) await audioStates(page, w, h);
      check(errors.length === 0, 'page errors: ' + errors.join(' | '));
    } finally { await app.close(); }
  }
  await hiDpi();
};

// LED and card follow WP.emit('audio', {state}); the card says "resume" when the context is suspended.
async function audioStates(page, w, h) {
  const st = await page.evaluate(async () => {
    const out = {};
    const read = () => ({ led: document.getElementById('audioLed').className, txt: document.getElementById('audioLed').textContent,
      card: getComputedStyle(document.getElementById('startAudio')).display !== 'none', cardTxt: document.querySelector('#startAudio .sa-text').textContent });
    const was = WP.voice.started;
    for (const s of ['running', 'suspended', 'interrupted', 'running', 'closed']) {
      WP.voice.started = true; WP.emit('audio', { state: s });
      await new Promise(r => requestAnimationFrame(r));
      out[s] = read();
    }
    WP.voice.started = false; WP.emit('audio', { state: 'failed' }); await new Promise(r => requestAnimationFrame(r));
    out.failed = read();
    WP.voice.started = was;
    return out;
  });
  check(/\bon\b/.test(st.running.led) && !st.running.card, 'running: LED on, no card ' + JSON.stringify(st.running));
  check(/warn/.test(st.suspended.led) && st.suspended.card && /resume/i.test(st.suspended.cardTxt), 'suspended: amber LED + resume card ' + JSON.stringify(st.suspended));
  check(/warn/.test(st.interrupted.led) && st.interrupted.card, 'interrupted: amber LED + card ' + JSON.stringify(st.interrupted));
  check(/err/.test(st.closed.led) && st.closed.card, 'closed: red LED + card ' + JSON.stringify(st.closed));
  check(/err/.test(st.failed.led) && st.failed.card, 'failed: red LED + card ' + JSON.stringify(st.failed));
  await page.evaluate(() => { WP.voice.started = true; WP.emit('audio', { state: 'suspended' }); });
  await page.waitForTimeout(50);
  await page.screenshot({ path: `${OUT}/ui-audio-suspended-${w}x${h}.png` });
  await page.evaluate(() => { WP.voice.started = false; WP.emit('audio', { state: 'closed' }); });
}

// At devicePixelRatio 2 (and a fractional 1.25) every canvas's backing store is round(cssSize * dpr).
async function hiDpi() {
  const app = await open({ viewport: { width: 1440, height: 900 } });
  try {
    for (const dpr of [2, 1.25]) {
      const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
      await page.goto(app.page.url());
      await page.waitForFunction(() => WP.ui && WP.ui.ready && WP.ui.stats.frames > 20, null, { timeout: 8000 });
      const bad = await page.evaluate(() => [...document.querySelectorAll('canvas')].map(c => {
        const r = c.getBoundingClientRect(), d = devicePixelRatio;
        return { id: c.id || c.parentNode.dataset.key, w: c.width, h: c.height, ew: Math.round(r.width * d), eh: Math.round(r.height * d) };
      }).filter(c => c.w !== c.ew || c.h !== c.eh));
      check(bad.length === 0, `dpr ${dpr}: canvas backing size != round(css*dpr): ${JSON.stringify(bad)}`);
      if (dpr === 2) await page.screenshot({ path: `${OUT}/ui-1440x900@2.png` });
      await page.close();
    }
  } finally { await app.close(); }
}
