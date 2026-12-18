// Voice worklet test (dev-voice): the AudioWorklet loads from a file:// page via the data: URL, produces sound,
// posts meters of the contract shape, and send() before start() is harmless. Uses a temp page outside the repo
// that loads only js/voice/*.js, so it does not depend on the rest of the app.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { check, ROOT } = require('./lib.js');

module.exports = async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-voice-'));
  const page = path.join(dir, 'voice.html');
  const src = f => 'file://' + path.join(ROOT, 'js', 'voice', f);
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><body>' +
    // minimal event bus stand-in (core.js is not loaded here) to see the engine's 'audio' events
    '<script>window.WP={_ev:[],emit:function(n,d){if(n==="audio")WP._ev.push(d.state);}};</script>' +
    ['dsp.js', 'analyze.js', 'worklet.js', 'engine.js', 'offline.js'].map(f => '<script src="' + src(f) + '"></script>').join('') +
    '</body>');
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    args: ['--autoplay-policy=no-user-gesture-required']
  });
  try {
    const p = await browser.newPage();
    const errors = [];
    p.on('pageerror', e => errors.push(String(e)));
    p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto('file://' + page);
    const r = await p.evaluate(async () => {
      const V = WP.voice;
      // before start: must not throw; a 'set' is kept, a note is dropped
      V.send({ type: 'set', key: 'vibDepth', value: 50 });
      V.send({ type: 'gain', value: 1, ms: 10 });
      const before = { started: V.started, now: V.now() };
      await V.start();
      await V.start();   // second call is harmless
      const ms = [];
      V.onMeter(m => ms.push(m));
      await new Promise(r => setTimeout(r, 150));
      const silentRms = ms.length ? Math.max(...ms.map(m => m.rms)) : -1;
      const t0 = V.now();
      V.send({ type: 'pitch', hz: 220, glide: 0 });
      V.send({ type: 'seq', segs: [{ ctrl: WP.dsp.NEUTRAL, dur: 100 }] });
      V.send({ type: 'gain', value: 1, ms: 20 });
      await new Promise(r => setTimeout(r, 700));
      const playing = ms.slice(-10);
      const pl = playing[playing.length - 1];   // copy now: older meters' buffers get recycled
      const lastCopy = { diam: pl.diam, isF32: pl.diam instanceof Float32Array, diamLen: pl.diam.length, noseLen: pl.nose.length,
        scopeLen: pl.scope.length, scope: Array.from(pl.scope) };
      V.send({ type: 'stop' });
      await new Promise(r => setTimeout(r, 400));
      const after = ms.slice(-3);
      const last = playing[playing.length - 1];
      // meter buffers are recycled: the newest two stay intact, older ones were handed back (detached)
      const newestOk = ms[ms.length - 1].diam.length === 44 && ms[ms.length - 2].scope.length === 1024;
      const recycled = ms.slice(0, -4).filter(m => m.diam.length === 0).length;
      // suspended (e.g. OS interruption) -> 'audio' event, then the next key press resumes
      await V.ctx.suspend();
      await new Promise(r => setTimeout(r, 100));
      const midState = V.state;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      await new Promise(r => setTimeout(r, 300));
      const states = WP._ev.slice();
      const scopePk = Math.max(...lastCopy.scope.map(Math.abs));
      return {
        before, silentRms, newestOk, recycled, midState, states, endState: V.state, started: V.started, rate: V.rate, t0, frame: last.frame,
        count: ms.length, f0: playing.map(m => m.f0), rms: Math.min(...playing.map(m => m.rms)), afterRms: Math.max(...after.map(m => m.rms)),
        diamLen: lastCopy.diamLen, diamIsF32: lastCopy.isF32, noseLen: lastCopy.noseLen, scopeLen: lastCopy.scopeLen,
        scopePk, hasCtrl: typeof last.ctrl.tongueX === 'number', velum: typeof last.velum, url: WP.voiceWorklet.url().slice(0, 21), mode: V.mode
      };
    });
    check(!errors.length, 'page errors: ' + errors.join(' | '));
    check(r.before.started === false && r.before.now === 0, 'before start: started false, now 0');
    check(r.started && (r.rate === 44100 || r.rate === 48000 || r.rate > 8000), 'engine started, rate ' + r.rate);
    check(r.url === 'data:text/javascript;' && r.mode === 'worklet-data', 'worklet must load from a data: URL, mode ' + r.mode);
    check(r.silentRms >= 0 && r.silentRms < 1e-4, 'a gain event sent before start must be dropped (rms ' + r.silentRms + ')');
    check(r.count >= 40, 'meters should arrive ~60/s, got ' + r.count + ' in ~1.25 s');
    check(r.rms > 0.02, 'worklet should produce sound, rms ' + r.rms);
    check(r.f0.every(f => Math.abs(1200 * Math.log2(f / 220)) < 10), 'meter f0 should read 220 Hz: ' + r.f0.join(','));
    check(r.afterRms < 0.01, 'stop should silence, rms ' + r.afterRms);
    check(r.newestOk, 'newest meters must keep their buffers');
    check(r.recycled > 10, 'older meter buffers should go back to the worklet, recycled ' + r.recycled);
    check(r.states[0] === 'running', "'audio' running should be emitted on start: " + r.states.join(','));
    check(r.midState === 'suspended' && r.states.includes('suspended'), 'suspend should emit suspended: ' + r.states.join(','));
    check(r.endState === 'running' && r.states[r.states.length - 1] === 'running', 'a key press should resume: ' + r.states.join(','));
    check(r.diamLen === 44 && r.diamIsF32 && r.noseLen === 28 && r.scopeLen === 1024 && r.hasCtrl && r.velum === 'number', 'meter shape');
    check(r.scopePk > 0.02 && r.scopePk <= 1, 'scope carries the output, peak ' + r.scopePk);
    check(r.frame > r.t0, 'meter frame follows the context clock');
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
