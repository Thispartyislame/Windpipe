// Voice start fallback test (dev-voice).
// 1. A single-file bundle of the app (every script and the CSS inlined) with a CSP that blocks data: and blob:
//    script URLs (like an app's file preview): addModule fails both ways, the engine falls back to the
//    ScriptProcessor ('script' mode) on the same AudioContext, sings a note at the right pitch (measured on the
//    real output through an AnalyserNode), without dropouts, page errors or leaked contexts; cancel works there.
// 2. The normal index.html still starts in 'worklet-data' mode.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { open, check, ROOT } = require('./lib.js');

// Inline every <script src> and <link rel=stylesheet> of index.html into one HTML file (scripts that are listed
// but missing on disk are skipped). `head` is extra markup put right after <head>.
function bundle(head) {
  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (m, href) =>
    '<style>' + fs.readFileSync(path.join(ROOT, href), 'utf8').replace(/<\/style/gi, '<\\/style') + '</style>');
  html = html.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => {
    const f = path.join(ROOT, src);
    if (!fs.existsSync(f)) return '';
    return '<script>' + fs.readFileSync(f, 'utf8').replace(/<\/script/gi, '<\\/script') + '</script>';
  });
  return html.replace(/<head>/i, '<head>' + head);
}

// Runs in the page: start audio, sing A3 for ~0.9 s, capture the output, measure.
async function singAndMeasure(p) {
  return p.evaluate(async () => {
    const V = WP.voice, sleep = ms => new Promise(r => setTimeout(r, ms));
    // count AudioContexts made (a failed worklet attempt must not create or leak extra ones)
    let made = 0;
    const AC = window.AudioContext;
    window.AudioContext = function (o) { made++; return new AC(o); };
    window.AudioContext.prototype = AC.prototype;
    // time the DSP per callback and the gaps between callbacks (script mode runs WP.dsp.process on this thread)
    const proc = WP.dsp.process, cost = [], gaps = []; let lastAt = 0;
    WP.dsp.process = function (st, out, n) {
      const t = performance.now();
      const r = proc(st, out, n);
      if (n < 512) return r;   // warm-up slices
      if (lastAt) gaps.push(t - lastAt);
      lastAt = t;
      cost.push(performance.now() - t);
      return r;
    };
    await V.start();
    window.AudioContext = AC;
    const an = V.ctx.createAnalyser();
    an.fftSize = 32768;
    V.out.connect(an);
    const ms = []; V.onMeter(m => ms.push({ f0: m.f0, rms: m.rms, frame: m.frame, diam: m.diam.length, scope: m.scope.length }));
    await sleep(200);
    // a future gain event that gets cancelled must not sound
    const f = V.now();
    V.send({ t: f + V.rate * 0.05, type: 'gain', value: 1, ms: 10 });
    V.send({ type: 'pitch', hz: 220, glide: 0 });
    V.send({ type: 'seq', segs: [{ ctrl: WP.dsp.NEUTRAL, dur: 100 }] });
    V.send({ type: 'cancel', from: f + 1 });
    await sleep(250);
    const cancelledRms = Math.max(0, ...ms.slice(-5).map(m => m.rms));
    // now sing
    const nowA = V.now(); await sleep(30); const nowB = V.now();
    V.send({ type: 'gain', value: 1, ms: 20 });
    await sleep(900);
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    const recent = ms.slice(-10);
    V.send({ type: 'stop' });
    await sleep(300);
    const afterRms = Math.max(...ms.slice(-3).map(m => m.rms));
    // the last ~0.5 s of the capture is the held note: look for dropouts (runs of exact zeros) and measure pitch
    const rate = V.ctx.sampleRate, held = buf.subarray(buf.length - Math.round(rate * 0.5));
    let run = 0, maxRun = 0;
    for (let i = 0; i < held.length; i++) { if (held[i] === 0) { run++; if (run > maxRun) maxRun = run; } else run = 0; }
    let pk = 0; for (let i = 0; i < held.length; i++) pk = Math.max(pk, Math.abs(held[i]));
    const hz = WP.analyze.pitch(Array.from(held), rate, 0.05, 0.45);
    WP.dsp.process = proc;
    cost.sort((a, b) => a - b); gaps.sort((a, b) => a - b);
    return {
      mode: V.mode, errors: V.startErrors, started: V.started, state: V.state, rate, made, bufferSize: V.bufferSize,
      cancelledRms, afterRms, hz, maxRun, pk, nowStep: nowB - nowA,
      meterCount: ms.length, meterF0: recent.map(m => m.f0), meterShape: recent.every(m => m.diam === 44 && m.scope === 1024),
      frames: recent.map(m => m.frame), cost50: cost[cost.length >> 1], cost99: cost[Math.floor(cost.length * 0.99)],
      gapMax: gaps[gaps.length - 1], calls: cost.length, lates: V.lates()
    };
  });
}

module.exports = async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-fallback-'));
  try {
    // ---- 1. CSP-blocked bundle -> script mode ----
    const csp = '<meta http-equiv="Content-Security-Policy" content="script-src \'unsafe-inline\' \'unsafe-eval\'">';
    const page = path.join(dir, 'windpipe-csp.html');
    fs.writeFileSync(page, bundle(csp));
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required']
    });
    let r;
    try {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      p.on('pageerror', e => errors.push(String(e)));
      // the CSP refusals themselves are expected console errors
      p.on('console', m => { if (m.type() === 'error' && !/Content Security Policy|Refused to/i.test(m.text())) errors.push(m.text()); });
      await p.goto('file://' + page + '?test=1');
      await p.waitForFunction(() => window.WP && window.WP.debug && window.WP.voice);
      r = await singAndMeasure(p);
      // the app's own Z key also sings through script mode
      const z = await p.evaluate(async () => {
        const sleep = ms => new Promise(res => setTimeout(res, ms));
        let pk = 0; const off = WP.voice.onMeter(m => { if (m.rms > pk) pk = m.rms; });
        WP.perform.keyDown('KeyZ'); await sleep(500); WP.perform.keyUp('KeyZ'); await sleep(300);
        off(); return pk;
      });
      check(!errors.length, 'page errors: ' + errors.join(' | '));
      console.log('  csp bundle: mode ' + r.mode + ', buffer ' + r.bufferSize + ' @ ' + r.rate + ' Hz, attempts failed: ' +
        r.errors.map(e => e.mode + ' (' + e.error.slice(0, 60) + ')').join(', '));
      console.log('  script mode: dsp per callback median ' + r.cost50.toFixed(2) + ' ms, p99 ' + r.cost99.toFixed(2) +
        ' ms (buffer = ' + (1000 * r.bufferSize / r.rate).toFixed(1) + ' ms), max callback gap ' + r.gapMax.toFixed(1) +
        ' ms, late buffers ' + r.lates + '; output ' + r.hz.toFixed(1) + ' Hz, longest zero run ' + r.maxRun + ', Z rms ' + z.toFixed(3));
      check(r.mode === 'script', 'CSP page should fall back to script mode, got ' + r.mode);
      check(r.errors.length === 2 && r.errors[0].mode === 'worklet-data' && r.errors[1].mode === 'worklet-blob',
        'both worklet attempts should be recorded as failed: ' + JSON.stringify(r.errors));
      check(r.made <= 1, 'one AudioContext for all attempts, made ' + r.made);
      check(r.started && r.state === 'running', 'started and running: ' + r.state);
      check(r.cancelledRms < 1e-4, 'a cancelled gain event must not sound, rms ' + r.cancelledRms);
      check(Math.abs(1200 * Math.log2(r.hz / 220)) < 10, 'output pitch should be 220 Hz, got ' + r.hz);
      check(r.meterF0.every(f => Math.abs(1200 * Math.log2(f / 220)) < 10), 'meter f0 220: ' + r.meterF0.join(','));
      check(r.meterShape && r.meterCount >= 40, 'meters of the contract shape ~50-60/s, got ' + r.meterCount);
      check(r.frames.every((f, i) => !i || f > r.frames[i - 1]), 'meter frames increase');
      check(r.pk > 0.05 && r.pk <= 1, 'held note peak ' + r.pk);
      check(r.maxRun < 32, 'no dropouts in the held note (longest run of zeros ' + r.maxRun + ')');
      check(r.afterRms < 0.01, 'stop silences, rms ' + r.afterRms);
      check(r.nowStep > 0 && r.nowStep < r.rate * 0.1, 'now() advances between callbacks: ' + r.nowStep);
      check(z > 0.02, 'Z key should sing in script mode, rms ' + z);
    } finally { await browser.close(); }

    // ---- 2. normal page -> worklet-data ----
    const app = await open();
    try {
      const m = await app.page.evaluate(async () => { await WP.voice.start(); return { mode: WP.voice.mode, errors: WP.voice.startErrors.length }; });
      console.log('  normal page: mode ' + m.mode);
      check(m.mode === 'worklet-data' && m.errors === 0, 'normal page should use the data: URL worklet, got ' + m.mode);
      check(!app.errors.length, 'page errors: ' + app.errors.join(' | '));
    } finally { await app.close(); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
