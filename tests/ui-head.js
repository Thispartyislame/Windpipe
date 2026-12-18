// Head view follows the meter: different tract shapes (/a/ /i/ /u/ /s/ and a nasal) draw visibly different
// pictures (pixel difference), the neutral picture is drawn with no meter, and scope/spectrum/readout react.
// Saves the head pictures to /tmp/windpipe-shots/head-*.png.
const fs = require('fs');
const { open, check } = require('./lib');
const OUT = '/tmp/windpipe-shots';

module.exports = async function () {
  fs.mkdirSync(OUT, { recursive: true });
  const app = await open({ viewport: { width: 1280, height: 720 } });
  const { page, errors } = app;
  try {
    await page.waitForFunction(() => WP.ui && WP.ui.ready);
    // grab the head canvas pixels after the smoothing has settled
    await page.evaluate(() => {
      window.__grab = async (shape) => {
        WP.ui.setMeter(shape ? WP.ui.head.fakeMeter(shape, { rms: 0.15, f0: 220 }) : null);
        await new Promise(r => setTimeout(r, 450));
        const cv = document.getElementById('headCanvas');
        const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
        const g = new Uint8Array(d.length / 4);
        for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
        window.__px = window.__px || {}; window.__px[shape || 'none'] = g;
        return cv.toDataURL('image/png');
      };
      window.__diff = (a, b) => {
        const A = window.__px[a], B = window.__px[b]; let n = 0;
        for (let i = 0; i < A.length; i++) if (Math.abs(A[i] - B[i]) > 24) n++;
        return n / A.length;
      };
    });
    for (const s of [null, 'a', 'i', 'u', 's', 'm']) {
      const url = await page.evaluate(s => window.__grab(s), s);
      fs.writeFileSync(`${OUT}/head-${s || 'none'}.png`, Buffer.from(url.split(',')[1], 'base64'));
    }
    const pairs = [['a', 'i'], ['a', 'u'], ['i', 'u'], ['i', 's'], ['a', 'm'], ['none', 'a']];
    const res = {};
    for (const [a, b] of pairs) res[a + '/' + b] = await page.evaluate(([a, b]) => window.__diff(a, b), [a, b]);
    console.log('  head pixel difference:', Object.entries(res).map(([k, v]) => k + ' ' + (v * 100).toFixed(2) + '%').join(', '));
    for (const k in res) check(res[k] > 0.004, `head view barely changes for ${k}: ${(res[k] * 100).toFixed(3)}%`);
    // the neutral (no meter) drawing has the airway, the wireframe and visible content
    const lit = await page.evaluate(() => { const g = window.__px.none; let n = 0; for (let i = 0; i < g.length; i++) if (g[i] > 60) n++; return n / g.length; });
    check(lit > 0.01, 'neutral head drawn: lit fraction ' + lit);

    // scope + spectrum + readout follow a voiced meter
    await page.evaluate(() => WP.ui.setMeter(WP.ui.head.fakeMeter('a', { rms: 0.2, f0: 220 })));
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const lit = id => { const cv = document.getElementById(id), d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 1] > 120) n++; return n / (d.length / 4); };
      return { scope: lit('scopeCanvas'), spec: lit('specCanvas'), note: document.getElementById('roNote').textContent, f: WP.ui.spectrum.formants };
    });
    check(r.scope > 0.003 && r.spec > 0.003, 'scope and spectrum draw: ' + JSON.stringify(r));
    check(r.note === 'A3', 'pitch readout shows A3 for 220 Hz: ' + r.note);
    check(r.f && r.f.f1 > 400 && r.f.f1 < 1100, 'F1 marker for /a/ in range: ' + JSON.stringify(r.f));
    await page.evaluate(() => WP.ui.setMeter(null));
    check(errors.length === 0, 'page errors: ' + errors.join(' | '));
  } finally { await app.close(); }
};
