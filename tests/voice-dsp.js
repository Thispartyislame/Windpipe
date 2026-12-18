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

  const db = x => 20 * Math.log10(Math.max(1e-12, x));
  const meanRms = (s, a, b) => { const r = A.rms(s, R).slice(Math.round(a * 100), Math.round(b * 100)); return r.reduce((x, y) => x + y, 0) / r.length; };
  // direct DSP run (lets a test look at internal state such as the limiter gain)
  const runDsp = (ev, secs, setup) => {
    const st = WP.dsp.create(R, 1); if (setup) setup(st);
    for (const e of ev) WP.dsp.event(st, Object.assign({}, e));
    const out = new Float32Array(f(secs)); let minG = 1, lateG = 1;   // lowest limiter gain overall / after 0.3 s
    for (let p = 0; p < out.length; p += 128) {
      WP.dsp.process(st, out.subarray(p, Math.min(out.length, p + 128)), Math.min(128, out.length - p));
      minG = Math.min(minG, st.limG); if (p > f(0.3)) lateG = Math.min(lateG, st.limG);
    }
    return { s: out, st, minG, lateG };
  };
  const note = (ctrl, hz, extra) => [{ t: 0, type: 'set', key: 'room', value: 0.15 }, { t: 0, type: 'pitch', hz, glide: 0 },
    { t: 0, type: 'seq', segs: [{ ctrl, dur: 100 }] }, { t: 0, type: 'gain', value: 1, ms: 20 }].concat(extra || []);

  // --- cancel: drops queued events at/after `from` that were sent before it; later events still play ---
  {
    const base = [{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: V.a, dur: 100 }] }, { t: 0, type: 'gain', value: 1, ms: 20 }];
    const fade = base.concat([{ t: f(0.6), type: 'gain', value: 0, ms: 30 }]);
    const plain = render(fade, 1.0).samples;
    const canc = render(fade.concat([{ t: f(0.4), type: 'cancel', from: f(0.5) }]), 1.0).samples;
    check(meanRms(plain, 0.75, 0.95) < 1e-3, 'reference: the future fade should silence');
    check(meanRms(canc, 0.75, 0.95) > 0.05, 'cancel should take back the queued fade, rms ' + meanRms(canc, 0.75, 0.95));
    // events before `from` stay; events sent after the cancel stay
    const mixed = render(base.concat([{ t: f(0.3), type: 'pitch', hz: 330, glide: 0 }, { t: f(0.6), type: 'gain', value: 0, ms: 30 },
      { t: f(0.4), type: 'cancel', from: f(0.5) }, { t: f(0.7), type: 'pitch', hz: 165, glide: 0 }]), 1.0).samples;
    const c1 = A.cents(A.pitch(mixed, R, 0.35, 0.65), 330), c2 = A.cents(A.pitch(mixed, R, 0.75, 0.95), 165);
    check(Math.abs(c1) < 15 && Math.abs(c2) < 15, 'cancel kept the wrong events: ' + c1.toFixed(0) + ' / ' + c2.toFixed(0) + ' cents');
    // the same through the raw DSP: a cancel arriving later only removes what is still queued
    const st = WP.dsp.create(R, 1);
    WP.dsp.event(st, { t: 100, type: 'gain', value: 1, ms: 5 }); WP.dsp.event(st, { t: 5000, type: 'gain', value: 0, ms: 5 });
    WP.dsp.event(st, { t: 9000, type: 'vib', on: true }); WP.dsp.event(st, { type: 'cancel', from: 5000 });
    check(st.queue.length === 1 && st.queue[0]._t === 100 && st.nextT === 100, 'cancel should leave only the event before from');
  }

  // --- room: turning it to 0 must not freeze an old tail that comes back later ---
  {
    const ev = [{ t: 0, type: 'set', key: 'room', value: 1 }, { t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: V.a, dur: 10 }] },
      { t: 0, type: 'gain', value: 1, ms: 15 }, { t: f(0.5), type: 'set', key: 'room', value: 0 }, { t: f(0.5), type: 'stop' },
      { t: f(2.0), type: 'set', key: 'room', value: 0.5 }];
    const s = render(ev, 3.0, { settings: { room: 1 } }).samples;
    check(meanRms(s, 2.0, 2.4) < 1e-5, 'room ghost: stale reverb tail replayed, rms ' + meanRms(s, 2.0, 2.4));
    // room 0.6 -> 0 while the tail rings: the wet part fades, no click
    const s2 = render([{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: V.a, dur: 10 }] }, { t: 0, type: 'gain', value: 1, ms: 15 },
      { t: f(0.5), type: 'stop' }, { t: f(0.6), type: 'set', key: 'room', value: 0 }], 1.0, { settings: { room: 0.6 } }).samples;
    check(A.maxJump(s2, f(0.59), f(0.7)) < 0.01, 'room to 0 clicks: ' + A.maxJump(s2, f(0.59), f(0.7)).toFixed(4));
  }

  // --- gain staging: at volume 0.8 a held note never reaches the limiter, accents only lightly ---
  {
    for (const [hz, v] of [[440, 'a'], [880, 'a'], [880, 'i'], [110, 'u']]) {
      const r = runDsp(note(V[v], hz), 1.2), late = r.lateG;
      let pk = 0; for (let k = f(0.3); k < r.s.length; k++) pk = Math.max(pk, Math.abs(r.s[k]));
      check(db(late) > -0.5, `/${v}/ ${hz} Hz held: limiter working ${db(late).toFixed(1)} dB`);
      check(pk < 0.85, `/${v}/ ${hz} Hz held: peak ${pk.toFixed(2)} in the limiter/clip zone`);
      check(db(r.minG) > -4, `/${v}/ ${hz} Hz onset: limiter ${db(r.minG).toFixed(1)} dB`);
    }
    const acc = runDsp(note(V.a, 440, [{ t: 0, type: 'accent', amount: 1 }]), 1.0);
    check(db(acc.minG) > -3, 'accent at A4: limiter ' + db(acc.minG).toFixed(1) + ' dB');
  }

  // --- even loudness across vowels and notes A2..A5 (normaliser) ---
  {
    const lv = [];
    for (const v of ['a', 'i', 'u']) for (const hz of [110, 220, 440, 880]) {
      const s = render(note(V[v], hz), 0.8, { settings: { room: 0 } }).samples;
      lv.push([v + hz, db(meanRms(s, 0.35, 0.75))]);
    }
    const vals = lv.map(x => x[1]).sort((a, b) => a - b), med = vals[Math.floor(vals.length / 2)];
    const bad = lv.filter(x => Math.abs(x[1] - med) > 3);
    check(!bad.length, 'vowel levels off the median ' + med.toFixed(1) + ' dB by > 3 dB: ' + bad.map(x => x[0] + ' ' + x[1].toFixed(1)).join(', '));
    // switching from a quiet-natured /i/ A5 to an /a/ A5 (normaliser far off): settles within 250 ms, no blast
    const ev = note(V.i, 880).concat([{ t: f(1.0), type: 'gain', value: 0, ms: 30 }, { t: f(1.05), type: 'seq', segs: [{ ctrl: V.a, dur: 10 }] },
      { t: f(1.05), type: 'gain', value: 1, ms: 15 }]);
    const s = render(ev, 1.8, { settings: { room: 0 } }).samples;
    const li = db(meanRms(s, 0.6, 0.95)), la = db(meanRms(s, 1.35, 1.75));
    check(Math.abs(la - li) < 4, '/i/ -> /a/ at A5 level ' + li.toFixed(1) + ' -> ' + la.toFixed(1));
    noBad(s, 'i->a A5');
  }

  // --- fricative spectra: /s/ hiss 4.5-8 kHz, little above 12 kHz; /sh/ lower; /th/ broad and weak; /z/ voiced + hiss ---
  {
    const fr = (ctrl) => render([{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: C(ctrl), dur: 10 }] },
      { t: 0, type: 'gain', value: 1, ms: 15 }], 0.8, { settings: { room: 0 } }).samples;
    const share = (s, lo, hi) => A.bandEnergy(s, R, lo, hi, 0.2, 0.75);
    const S = { tipPlace: 0.5, tipClose: 0.92, lipOpen: 0.85, lipRound: 0, voice: 0, fric: 0.6 };
    for (const tongue of [{ tongueX: 0.9, tongueY: 0.15 }, { tongueX: 0.75, tongueY: 0.3 }, { tongueX: 0.5, tongueY: 0.5 }]) {
      const s = fr(Object.assign({}, tongue, S));
      const mid = share(s, 4000, 9000), top = share(s, 12000, 22050);
      check(mid > 0.55 && top < 0.15, '/s/ ' + JSON.stringify(tongue) + ': 4-9 kHz ' + mid.toFixed(2) + ', >12 kHz ' + top.toFixed(2));
    }
    const sh = fr({ tipPlace: 0.85, tipClose: 0.9, tongueX: 0.7, tongueY: 0.4, lipRound: 0.3, lipOpen: 0.6, voice: 0, fric: 0.9 });
    check(share(sh, 2000, 5000) > 0.6 && share(sh, 6000, 22050) < 0.1, '/sh/ 2-5 kHz ' + share(sh, 2000, 5000).toFixed(2));
    const th = fr({ tongueX: 0.75, tongueY: 0.3, tipPlace: 0, tipClose: 0.9, lipOpen: 0.8, lipRound: 0.05, voice: 0, fric: 0.6 });
    const sS = fr(Object.assign({ tongueX: 0.75, tongueY: 0.3 }, S));
    check(share(th, 12000, 22050) < 0.2, '/th/ should not whistle above 12 kHz: ' + share(th, 12000, 22050).toFixed(2));
    check(meanRms(th, 0.2, 0.75) < meanRms(sS, 0.2, 0.75) * 0.7, '/th/ should be weaker than /s/');
    const z = fr(Object.assign({ tongueX: 0.75, tongueY: 0.3 }, S, { voice: 0.45, fric: 0.6 }));
    check(share(z, 4000, 11000) > 0.3, '/z/ frication 4-11 kHz share ' + share(z, 4000, 11000).toFixed(2));
    check(share(z, 80, 600) > 0.02, '/z/ should carry voicing under the hiss: ' + share(z, 80, 600).toFixed(3));
  }

  // --- idle path: skipping the silent waveguide does not change the sound, and saves CPU ---
  {
    const ev = [{ t: 0, type: 'pitch', hz: 220, glide: 0 }, { t: 0, type: 'seq', segs: [{ ctrl: V.a, dur: 100 }] }, { t: 0, type: 'gain', value: 1, ms: 20 },
      { t: f(0.4), type: 'stop' }, { t: f(2.5), type: 'seq', segs: [{ ctrl: V.i, dur: 100 }] }, { t: f(2.5), type: 'gain', value: 1, ms: 20 },
      { t: f(2.5), type: 'pitch', hz: 330, glide: 50 }, { t: f(3.0), type: 'gain', value: 0, ms: 40 }];   // idle at ~1.5 s and again from ~4.1 s
    const a = runDsp(ev, 4.6), b = runDsp(ev, 4.6, st => { st.noIdle = true; });
    let md = 0; for (let k = 0; k < a.s.length; k++) md = Math.max(md, Math.abs(a.s[k] - b.s[k]));
    check(md < 1e-6, 'idle path changed the output by ' + md);
    check(a.st.idle, 'should be idle after the release tail');
    const t0 = Date.now(); runDsp([], 4.0); const idleMs = (Date.now() - t0) / 4;
    console.log('  voice-dsp: silent CPU ' + idleMs.toFixed(0) + ' ms per s of audio');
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
