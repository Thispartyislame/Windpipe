// Voice DSP tests (dev-voice). Pure Node: loads js/voice/{dsp,analyze,offline}.js into a fake window with vm,
// renders offline and checks the sound as numbers. No browser needed.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check, ROOT } = require('./lib.js');

function loadVoice() {
  const ctx = { console, Math, Float32Array, Float64Array, Int32Array, Uint8Array, ArrayBuffer, DataView };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['dsp.js', 'analyze.js', 'offline.js']) {
    const file = path.join(ROOT, 'js', 'voice', f);
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  return ctx.WP;
}

module.exports = async function () {
  const WP = loadVoice();
  const A = WP.analyze, R = 44100, f = s => Math.round(s * R);
  const N = WP.dsp.NEUTRAL, C = o => Object.assign({}, N, o);
  const V = {
    neutral: N,
    a: C({ tongueX: 0, tongueY: 0.8, lipOpen: 0.9, lipRound: 0 }),
    i: C({ tongueX: 0.85, tongueY: 0.15, lipOpen: 0.7, lipRound: 0 }),
    u: C({ tongueX: 0, tongueY: 0.1, lipOpen: 0.4, lipRound: 0.6 })
  };
  const render = (ev, secs, opts) => WP.voice.renderOffline(ev, secs, Object.assign({ rate: R, settings: { room: 0.15 } }, opts || {}));
  const sustain = (ctrl, hz, secs, extra) => render([
    { t: 0, type: 'pitch', hz, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl, dur: 100 }] }, { t: 0, type: 'gain', value: 1, ms: 20 }
  ].concat(extra || []), secs || 1.2);
  const noBad = (s, what) => {
    let pk = 0;
    for (let k = 0; k < s.length; k++) { const x = s[k]; check(x === x && Math.abs(x) !== Infinity, what + ': NaN/Inf at ' + k); if (Math.abs(x) > pk) pk = Math.abs(x); }
    check(pk <= 1.0, what + ': peak ' + pk + ' above 1');
    return pk;
  };

  // --- contract shape ---
  check(typeof WP.dspFactory === 'function' && WP.dsp && WP.dsp.create && WP.dsp.event && WP.dsp.process, 'dsp contract');
  check(!/\bWP\b/.test(WP.dspFactory.toString().replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')), 'dspFactory must not reference WP (it is stringified into the worklet)');
  const d = WP.dsp.diameters(N);
  check(d.length === 44, 'diameters length 44');

  // --- pitch within +-10 cents after a glide, A2 A3 A4 ---
  for (const [note, hz] of [['A2', 110], ['A3', 220], ['A4', 440]]) {
    const r = sustain(V.a, hz * 0.75, 1.2, [{ t: f(0.15), type: 'pitch', hz, glide: 150 }]);
    noBad(r.samples, 'pitch ' + note);
    const c = A.cents(A.pitch(r.samples, R, 0.45, 1.15), hz);
    check(Math.abs(c) <= 10, note + ' pitch off by ' + c.toFixed(1) + ' cents');
  }

  // --- formants for neutral, /a/, /i/, /u/ at A3 ---
  const want = {
    neutral: [[400, 600], [1300, 1750]],
    a: [[650, 950], [1000, 1450]],
    i: [[180, 400], [1950, 2600]],
    u: [[200, 450], [550, 1000]]
  };
  const got = {};
  for (const v of Object.keys(want)) {
    const r = sustain(V[v], 220, 1.0);
    const F = A.formantsAt(r.samples, R, 0.3, 0.95);
    got[v] = F;
    check(F[0] >= want[v][0][0] && F[0] <= want[v][0][1], '/' + v + '/ F1 ' + F[0] + ' outside ' + want[v][0]);
    check(F[1] >= want[v][1][0] && F[1] <= want[v][1][1], '/' + v + '/ F2 ' + F[1] + ' outside ' + want[v][1]);
  }
  // tract size scales formants (bigger tract -> lower)
  {
    // at A2 (dense harmonics) so LPC is not pulled onto a harmonic
    const at = size => {
      const r = render([{ t: 0, type: 'set', key: 'tractSize', value: size }, { t: 0, type: 'pitch', hz: 110, glide: 0 },
        { t: 0, type: 'seq', segs: [{ ctrl: N, dur: 100 }] }, { t: 0, type: 'gain', value: 1, ms: 20 }], 1.0);
      return A.formantsAt(r.samples, R, 0.3, 0.95);
    };
    const F1 = at(1), F = at(1.2);
    check(F[0] < F1[0] * 0.92 && F[1] < F1[1] * 0.92, 'tractSize 1.2 should lower formants: ' + F + ' vs ' + F1);
  }

  // --- clicks: start, retrigger (pitch jump + seq change), stop ---
  {
    const r = render([
      { t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: V.a, dur: 100 }] },
      { t: f(0.2), type: 'gain', value: 1, ms: 10 },
      { t: f(0.8), type: 'seq', segs: [{ ctrl: V.i, dur: 100 }] }, { t: f(0.8), type: 'pitch', hz: 330, glide: 0 },
      { t: f(1.4), type: 'stop' }
    ], 2.0, { settings: { room: 0 } });
    const s = r.samples, mj = (a, b) => A.maxJump(s, f(a), f(b));
    noBad(s, 'clicks');
    const steadyA = mj(0.5, 0.78), steadyI = mj(1.1, 1.38), ref = Math.max(steadyA, steadyI);
    check(mj(0, 0.199) < 1e-6, 'output before gain-on should be silent');
    check(mj(0.19, 0.3) <= steadyA * 1.25, 'click on start: ' + mj(0.19, 0.3).toFixed(3) + ' vs steady ' + steadyA.toFixed(3));
    check(mj(0.79, 0.9) <= ref * 1.6, 'click on retrigger: ' + mj(0.79, 0.9).toFixed(3) + ' vs steady ' + ref.toFixed(3));
    check(mj(1.39, 1.5) <= steadyI * 1.25, 'click on stop: ' + mj(1.39, 1.5).toFixed(3) + ' vs steady ' + steadyI.toFixed(3));
    check(mj(1.5, 2.0) < 0.002, 'not silent after stop: ' + mj(1.5, 2.0));
    // onset lands at the scripted frame (gain at 0.2 s): first audible sample within 10 ms after
    let first = -1; for (let k = 0; k < s.length; k++) if (Math.abs(s[k]) > 1e-3) { first = k; break; }
    check(first >= f(0.2) && first <= f(0.21), 'onset at ' + (first / R).toFixed(4) + ' s, scripted 0.2 s');
  }

  // --- vibrato depth matches the setting (peak deviation, cents) ---
  for (const depth of [35, 80]) {
    const r = render([{ t: 0, type: 'set', key: 'vibDepth', value: depth }, { t: 0, type: 'pitch', hz: 220, glide: 0 },
      { t: 0, type: 'seq', segs: [{ ctrl: V.a, dur: 100 }] }, { t: 0, type: 'gain', value: 1, ms: 20 },
      { t: f(0.3), type: 'vib', on: true }], 2.0);
    const fr = A.f0(r.samples, R).slice(80, 195).filter(x => x > 0).map(x => A.cents(x, 220)).sort((x, y) => x - y);
    const lo = fr[Math.floor(fr.length * 0.03)], hi = fr[Math.floor(fr.length * 0.97)], meas = (hi - lo) / 2;
    check(Math.abs(meas - depth) <= depth * 0.2, 'vibrato depth ' + meas.toFixed(1) + ' for setting ' + depth);
    const centre = (hi + lo) / 2;
    check(Math.abs(centre) < 8, 'vibrato centred on the note, centre ' + centre.toFixed(1));
  }
  // vibrato eases in: in the first 40 ms after on, deviation stays well below the depth
  {
    const r = render([{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: V.a, dur: 100 }] },
      { t: 0, type: 'gain', value: 1, ms: 20 }, { t: f(0.5), type: 'vib', on: true }], 1.0, { meters: true });
    const m = r.meters.filter(x => x.t > 0.5 && x.t < 0.54);
    check(m.length && m.every(x => x.vib < 0.35), 'vibrato should ease in over ~150 ms');
  }

  // --- fricative and plosive are measurably present ---
  {
    const s = C({ tipClose: 0.93, tipPlace: 0.55, voice: 0, fric: 1, tongueX: 0.75, tongueY: 0.35, lipOpen: 0.5 });
    const r = render([{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: s, dur: 10 }] },
      { t: f(0.05), type: 'gain', value: 1, ms: 15 }, { t: f(0.05), type: 'seq', segs: [{ ctrl: s, dur: 200 }, { ctrl: V.a, dur: 500 }] }], 1.0);
    noBad(r.samples, 'sa');
    const hfS = A.bandEnergy(r.samples, R, 3000, 10000, 0.1, 0.22), hfV = A.bandEnergy(r.samples, R, 3000, 10000, 0.6, 0.9);
    const rm = A.rms(r.samples, R), lvS = rm[16], lvV = rm[75];
    check(hfS > 0.5, '/s/ energy should sit above 3 kHz, got ' + hfS.toFixed(2));
    check(hfV < 0.05, 'vowel should not be noisy, HF ' + hfV.toFixed(3));
    check(lvS > lvV * 0.15 && lvS < lvV * 0.8, '/s/ level ' + lvS.toFixed(3) + ' vs vowel ' + lvV.toFixed(3));
  }
  {
    const p = C({ lipOpen: 0, voice: 0 }), asp = C({ lipOpen: 0.5, voice: 0, asp: 0.7 });
    const r = render([{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: p, dur: 10 }] },
      { t: f(0.05), type: 'gain', value: 1, ms: 15 },
      { t: f(0.05), type: 'seq', segs: [{ ctrl: p, dur: 80 }, { ctrl: asp, dur: 45 }, { ctrl: V.a, dur: 500 }] }], 0.8);
    noBad(r.samples, 'pa');
    const rm = A.rms(r.samples, R);
    const closure = Math.max(...rm.slice(6, 12)), burst = Math.max(...rm.slice(13, 18));
    check(closure < 0.005, '/p/ closure should be silent, rms ' + closure);
    check(burst > 0.03, '/p/ burst missing, rms ' + burst);
    const n = C({ lipOpen: 0, velum: 1 });
    const r2 = render([{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: n, dur: 100 }] },
      { t: 0, type: 'gain', value: 1, ms: 15 }], 0.5);
    const murmur = A.rms(r2.samples, R)[30];
    check(murmur > 0.03, '/m/ murmur through the nose missing, rms ' + murmur);
  }

  // --- determinism ---
  {
    const ev = [{ t: 0, type: 'pitch', hz: 196, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: V.i, dur: 100 }] },
      { t: 0, type: 'gain', value: 1, ms: 20 }, { t: f(0.2), type: 'vib', on: true }, { t: f(0.3), type: 'pitch', hz: 262, glide: 80 }];
    const a = render(ev, 0.6, { seed: 7 }).samples, b = render(ev, 0.6, { seed: 7 }).samples, c = render(ev, 0.6, { seed: 8 }).samples;
    let same = true, diff = false;
    for (let k = 0; k < a.length; k++) { if (a[k] !== b[k]) same = false; if (a[k] !== c[k]) diff = true; }
    check(same, 'same seed + events must give identical samples');
    check(diff, 'a different seed should change the noise/jitter');
  }

  // --- robustness: junk events, extreme settings, long silence ---
  {
    const r = render([
      { t: 0, type: 'pitch', hz: NaN }, { t: 0, type: 'gain', value: 'x' }, { t: 0, type: 'nope' }, { t: 0, type: 'seq', segs: [] },
      { t: 0, type: 'seq', segs: [{ ctrl: { tongueX: 5, tongueY: -3, lipOpen: NaN }, dur: -1 }] },
      { t: 0, type: 'set', key: 'tractSize', value: 0.8 }, { t: 0, type: 'set', key: 'room', value: 1 },
      { t: 0, type: 'set', key: 'tenseness', value: 1 }, { t: 0, type: 'set', key: 'breath', value: 1 },
      { t: 0, type: 'pitch', hz: 880, glide: 0 }, { t: 0, type: 'gain', value: 1, ms: 0 }, { t: 0, type: 'accent', amount: 1 },
      { t: f(0.5), type: 'set', key: 'tenseness', value: 0 }, { t: f(0.5), type: 'pitch', hz: 65, glide: 0 },
      { t: f(1.0), type: 'stop' }
    ], 3.0);
    noBad(r.samples, 'robustness');
  }

  // --- CPU: real-time factor ---
  {
    const t0 = Date.now();
    sustain(V.a, 220, 4.0);
    const ms = (Date.now() - t0) / 4;
    check(ms < 500, 'DSP too slow: ' + ms.toFixed(0) + ' ms per second of audio');
    console.log('  voice-dsp: CPU ' + ms.toFixed(0) + ' ms per s of audio; formants at A3 ' + JSON.stringify(got));
  }
};
