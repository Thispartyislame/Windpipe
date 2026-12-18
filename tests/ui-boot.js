// UI boots with no page errors at 1280x720 and 1920x1080, panels do not overlap and stay on screen,
// the start-audio state is shown, WP.ui.shot() returns a full-UI PNG. Screenshots go to
// /tmp/windpipe-shots/ (outside the repo) for a person to look at; frame time is printed.
const fs = require('fs');
const { open, check } = require('./lib');
const OUT = '/tmp/windpipe-shots';

function overlap(a, b) {
  return a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
}

module.exports = async function () {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [w, h] of [[1280, 720], [1920, 1080]]) {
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
      check(info.scrollW <= w && info.scrollH <= h, `page scrolls: ${info.scrollW}x${info.scrollH}`);
      check(info.stats.avgMs < 6, `UI work per frame too high: ${info.stats.avgMs.toFixed(2)} ms`);
      console.log(`  ${w}x${h}: UI work per frame avg ${info.stats.avgMs.toFixed(2)} ms, max ${info.stats.maxMs.toFixed(2)} ms, ${info.stats.fps.toFixed(0)} fps (headless)`);
      await page.screenshot({ path: `${OUT}/ui-${w}x${h}.png` });
      const url = await page.evaluate(() => WP.debug.shot());
      check(/^data:image\/png;base64,/.test(url) && url.length > 50000, 'shot() returns a PNG of the UI');
      fs.writeFileSync(`${OUT}/ui-shot-${w}x${h}.png`, Buffer.from(url.split(',')[1], 'base64'));
      check(errors.length === 0, 'page errors: ' + errors.join(' | '));
    } finally { await app.close(); }
  }
};
