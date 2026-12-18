/* Windpipe voice DSP (dev-voice).
 *
 * WP.dspFactory is ONE self-contained function: it references nothing outside itself, because its source text
 * is also pasted into the AudioWorklet ('(' + WP.dspFactory + ')()'). WP.dsp = WP.dspFactory().
 *
 *   dsp.create(rate, seed)  -> state (plain object, all buffers preallocated)
 *   dsp.event(state, ev)    -> schedules ev at frame ev.t (absolute sample frame; missing t = now). Events with
 *                              t in the past are applied at the start of the next process() call.
 *   dsp.process(state, out, n) fills out[0..n) with mono samples; applies queued events at their exact frame.
 *                              No allocation inside.
 *   dsp.meter(state, m?)    -> meter object {diam, nose, velum, f0, rms, scope, ctrl} (fills m if given)
 *   dsp.diameters(ctrl)     -> Float32Array(44) tract diameters for a ctrl frame (tools / tests; allocates)
 *   dsp.KEYS, dsp.NEUTRAL, dsp.N (44), dsp.NOSE_N (28), dsp.VELUM_AT (18)
 *
 * SIGNAL PATH
 *   Glottis: LF (Liljencrants-Fant) flow-derivative pulse, shape from tenseness via Fant's Rd
 *   (tenseness 0 -> Rd 2.7 breathy, 1 -> Rd 0.35 pressed), per-period jitter (~0.25%) and shimmer (~3%),
 *   slow pitch drift (a few cents), breath noise modulated by the glottal open phase, aspiration noise (asp).
 *   Tract: 44-segment Kelly-Lochbaum waveguide in volume-velocity waves, glottis reflection +0.75, lips -0.85,
 *   per-segment losses (more in narrow segments), 28-segment nasal branch joined by a 3-port junction at
 *   tract index 18 (between segments 17|18). The tract runs on its own clock Rt = 88 kHz / (tractSize * lipLen),
 *   so formants scale smoothly with tractSize and lip protrusion, independent of the output rate; its output is
 *   low-passed (4th-order Butterworth at 0.45*fs) and resampled to the output rate with a cubic interpolator.
 *   Turbulence noise is injected just downstream of the tightest constriction (scaled by fric, by how narrow
 *   the constriction is, by airflow and the glottal open phase when voiced). A plosive burst fires when a
 *   closure (diameter < 0.04) opens, scaled by how long it was held (pressure build-up) and by 1 - velum.
 *   A faint low-passed copy of the pharynx flow ("voice bar", throat-wall radiation) is mixed in only while the
 *   mouth is (nearly) closed, so b/d/g and m/n hum during closure. Nasal output is mixed at 0.7.
 *   Output: DC blocker, +4 dB presence peak at 2.5 kHz, volume, small FDN room reverb (room), peak limiter +
 *   soft clipper (never above 1.0). Higher notes get -1.5 dB/octave so loudness stays even across the range.
 *
 * EVENT DETAILS (contract in CLAUDE.md)
 *   seq    segs [{ctrl (partial ok: missing keys keep their target), dur ms, burst?}]; a seg with burst:false
 *          softens the release burst of a closure that opens during it. Last seg holds.
 *   pitch  hz 20..4000; glide ms (missing = setting 'glide'); smoothstep in log-frequency from the current pitch.
 *          The very first pitch event is applied instantly.
 *   gain   value 0..1.5 over ms (min 4 ms, smoothstep). accent amount 0..1: +45% at most, 6 ms attack, ~180 ms decay.
 *   vib    on/off eased over 150 ms; vibDepth = peak deviation in cents, vibRate Hz (+-5% slow random wander).
 *   stop   gain to 0 in 15 ms, then (at +20 ms) articulators return to neutral and any seq is dropped.
 *   set    tenseness, breath, tractSize (clamped 0.7..1.3), vibRate, vibDepth, glide, volume, room.
 *   meter.f0 is the pitch the glottis is actually producing (0 when silent or unvoiced), not an estimate.
 *
 * CTRL -> TRACT DIAMETERS (diameters in "cm-like" units; 1.5 = neutral, 0 = closed). Index 0 = glottis, 43 = lips.
 *   0..5   larynx, fixed 0.6 -> 1.2.
 *   4..40  shaped by the tongue body, modelled in a 2D midsagittal plane: the outer wall (back of pharynx ->
 *          soft palate -> hard palate -> alveolar ridge) is an arc of radius 3.5 around a centre O; segment i
 *          looks along the angle theta_i = 216 deg (pharynx, low-back) ... 45 deg (teeth, front-up)
 *          (velum ~152 deg at i 18, hard palate ~100 deg at i 28, alveolar ridge ~60 deg at i 37).
 *          The tongue body is a circle of radius 2.0 whose centre is displaced from O by
 *            dx = (tongueX - .5) * 2.5   (forward)      dy = (.5 - tongueY) * 2.5   (up)
 *          (displacement capped at 1.42, so the body never seals by itself). The diameter of segment i is the gap
 *          between the wall and the tongue surface along its ray, capped by the jaw/floor (2.6 pharynx, 2.4 mouth,
 *          2.0 at the teeth). With tongue centred (X .5, Y .5) the gap is 1.5 everywhere (neutral tube).
 *          So: tongueX 0 = tongue pushed into the pharynx, 1 = toward the hard palate/alveolar ridge;
 *          tongueY 0 = raised (narrow where it points), 1 = lowered (opens the palate, narrows nothing).
 *          Moving the tongue forward/up automatically widens the pharynx (as in real /i/), back/down narrows it.
 *   41..43 lips (40 is a blend of teeth and lips): d = lipOpen <= .6 ? 2.5*lipOpen : 1.5 + 2*(lipOpen-.6),
 *          times (1 - .55*lipRound). lipRound also lengthens the tract by up to 10% (protrusion, lowers formants).
 *   tip    closure centred at index 40 - 6*tipPlace (dental 40, alveolar 37, postalveolar 34), core +-0.75
 *          segments, tapering to +-2.5: d *= 1 - tipClose * profile. tipClose 1 = full closure; ~0.9 = /s/ gap.
 *   back   closure centred at 19 + 9*tongueX (uvular 19, velar 23.5, palatal 28), core +-1, taper +-3.5:
 *          d *= 1 - backClose * profile.
 *   velum  nasal port diameter = 1.1 * velum (0 = sealed).
 *   voice  glottal pulse amplitude; fric turbulence at the tightest constriction; asp aspiration at the glottis.
 * Each ctrl is followed by a critically damped 2-pole smoother; time to ~90% of a step (ms): tongue 75,
 *   lips 28 (rounding 55), tip 22, back 26, velum 60, voice 16, fric 16, asp 22.
 */
(function () {
  var root = (typeof window !== 'undefined') ? window : (typeof globalThis !== 'undefined' ? globalThis : this);
  var WP = root.WP = root.WP || {};

  WP.dspFactory = function dspFactory() {
    var PI = Math.PI, TWO_PI = 2 * Math.PI;
    var N = 44, NN = 28, VJ = 18;           // tract segments, nose segments, velum junction (between 17|18)
    var CT = 32;                            // control tick (output samples)
    var RT0 = 88000;                        // tract steps per second at tractSize 1
    var KEYS = ['tongueX', 'tongueY', 'lipOpen', 'lipRound', 'tipPlace', 'tipClose', 'backClose', 'velum', 'voice', 'fric', 'asp'];
    var NEUTRAL = [0.5, 0.5, 0.6, 0.2, 0.5, 0, 0, 0, 1, 0, 0];
    var T90 = [75, 75, 28, 55, 22, 22, 26, 60, 16, 16, 22];
    var NK = KEYS.length;
    var K_TX = 0, K_TY = 1, K_LO = 2, K_LR = 3, K_TP = 4, K_TC = 5, K_BC = 6, K_VE = 7, K_VO = 8, K_FR = 9, K_AS = 10;
    var SET_KEYS = { tenseness: 1, breath: 1, tractSize: 1, vibRate: 1, vibDepth: 1, glide: 1, volume: 1, room: 1 };

    // ---- geometry constants for the ctrl -> diameter map ----
    var RW = 3.5, RTONG = 2.0, TMAX = 1.36;
    var TH0 = 1.2 * PI, TH1 = 0.25 * PI, G0 = 4, G1 = 40;
    var LARYNX = [0.6, 0.62, 0.7, 0.85, 1.05, 1.25];
    var theta = new Float64Array(N), dmax = new Float64Array(N), noseRest = new Float64Array(NN);
    // Tongue-body centre displacement on a 3x3 grid, rows = tongueY 0 (high), .5, 1 (low), cols = tongueX 0 (back),
    // .5, 1 (front); given as [angle deg, distance] from the neutral centre (90 = up toward the palate,
    // 180 = back into the pharynx).
    var GRID = [[150, 1.25], [118, 1.25], [98, 1.22],
                [176, 0.9], [0, 0], [97, 0.6],
                [212, 1.15], [232, 0.9], [250, 0.85]];
    var GX = new Float64Array(9), GY = new Float64Array(9);
    (function () {
      for (var g = 0; g < 9; g++) { GX[g] = GRID[g][1] * Math.cos(GRID[g][0] * PI / 180); GY[g] = GRID[g][1] * Math.sin(GRID[g][0] * PI / 180); }
    })();
    (function () {
      for (var i = 0; i < N; i++) {
        var u = (i - G0) / (G1 - G0); if (u < 0) u = 0; if (u > 1) u = 1;
        theta[i] = TH0 - (TH0 - TH1) * u;
        dmax[i] = i < 16 ? 2.6 : (i < 37 ? 2.4 : 2.0);
      }
      for (var j = 0; j < NN; j++) {
        var x = j / (NN - 1);
        noseRest[j] = 0.95 + 0.75 * Math.pow(Math.sin(PI * x), 0.8);
      }
    })();

    function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
    function smoothstep(e0, e1, x) { var t = (x - e0) / (e1 - e0); t = t < 0 ? 0 : (t > 1 ? 1 : t); return t * t * (3 - 2 * t); }
    function softmin(a, b, k) { var d = a - b; return 0.5 * (a + b - Math.sqrt(d * d + k * k)); }
    function profile(u, core, edge) {   // 1 inside |u|<core, raised-cosine taper to 0 at |u|=edge
      u = u < 0 ? -u : u;
      if (u <= core) return 1;
      if (u >= edge) return 0;
      return 0.5 + 0.5 * Math.cos(PI * (u - core) / (edge - core));
    }

    // c: indexable ctrl values (array in KEYS order). Fills d (length N). Returns nasal port diameter.
    function shape(c, d) {
      var tx = clamp01(c[K_TX]), ty = clamp01(c[K_TY]);
      // tongue-body displacement: piecewise bilinear over the 3x3 vowel-chart grid (GX/GY)
      var gx = tx * 2, gy = ty * 2, ix = gx >= 2 ? 1 : Math.floor(gx), iy = gy >= 2 ? 1 : Math.floor(gy);
      var fx = gx - ix, fy = gy - iy, p00 = iy * 3 + ix, p01 = p00 + 1, p10 = p00 + 3, p11 = p00 + 4;
      var dx = (GX[p00] * (1 - fx) + GX[p01] * fx) * (1 - fy) + (GX[p10] * (1 - fx) + GX[p11] * fx) * fy;
      var dy = (GY[p00] * (1 - fx) + GY[p01] * fx) * (1 - fy) + (GY[p10] * (1 - fx) + GY[p11] * fx) * fy;
      var rho = Math.sqrt(dx * dx + dy * dy);
      if (rho > TMAX) { dx *= TMAX / rho; dy *= TMAX / rho; rho = TMAX; }
      var phi = Math.atan2(dy, dx);
      var lo = clamp01(c[K_LO]), lr = clamp01(c[K_LR]);
      var lipD = (lo <= 0.6 ? 2.5 * lo : 1.5 + 2 * (lo - 0.6)) * (1 - 0.55 * lr);
      for (var i = 0; i < N; i++) {
        var g;
        if (i >= G0 && i <= G1) {
          var del = theta[i] - phi;
          var s = rho * Math.sin(del);
          var r = rho * Math.cos(del) + Math.sqrt(RTONG * RTONG - s * s);
          g = softmin(RW - r, dmax[i], 0.25);
        } else g = 1.5;
        if (i < 6) {
          var w = smoothstep(3.5, 6.5, i);
          g = LARYNX[i] * (1 - w) + g * w;
        }
        if (i >= 41) g = lipD;
        else if (i === 40) g = 0.5 * (g + lipD);
        d[i] = g;
      }
      var tc = clamp01(c[K_TC]), bc = clamp01(c[K_BC]);
      if (tc > 0) {
        var ct = 40 - 6 * clamp01(c[K_TP]);
        for (var a = 30; a < N; a++) d[a] *= 1 - tc * profile(a - ct, 0.75, 2.5);
      }
      if (bc > 0) {
        var cb = 19 + 9 * tx;
        for (var b = 12; b < 34; b++) d[b] *= 1 - bc * profile(b - cb, 1.0, 3.5);
      }
      for (var k = 0; k < N; k++) if (d[k] < 0) d[k] = 0;
      return 1.1 * clamp01(c[K_VE]);
    }

    // ---- RNG (xorshift32), deterministic per seed ----
    function rnd(st) {   // [-1, 1)
      var x = st.rs | 0;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      st.rs = x;
      return (x >>> 0) / 2147483648 - 1;
    }

    // ---- biquad helpers (coefficient arrays: b0 b1 b2 a1 a2) ----
    function bqLow(c, o, f, q, fs) {
      var w = TWO_PI * f / fs, cs = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
      c[o] = (1 - cs) / 2 / a0; c[o + 1] = (1 - cs) / a0; c[o + 2] = (1 - cs) / 2 / a0;
      c[o + 3] = -2 * cs / a0; c[o + 4] = (1 - al) / a0;
    }
    function bqBand(c, o, f, q, fs) {   // constant 0 dB peak gain
      var w = TWO_PI * f / fs, cs = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
      c[o] = al / a0; c[o + 1] = 0; c[o + 2] = -al / a0;
      c[o + 3] = -2 * cs / a0; c[o + 4] = (1 - al) / a0;
    }

    // ---- LF glottal pulse: solve per period ----
    function lfSetup(st, tense) {
      var Rd = 2.7 - 2.35 * clamp01(tense);
      Rd *= 1 + 0.03 * rnd(st);
      if (Rd < 0.3) Rd = 0.3; if (Rd > 2.7) Rd = 2.7;
      var Ra = (-1 + 4.8 * Rd) / 100, Rk = (22.4 + 11.8 * Rd) / 100;
      var Rg = (Rk / 4) * (0.5 + 1.2 * Rk) / (0.11 * Rd - Ra * (0.5 + 1.2 * Rk));
      var Tp = 1 / (2 * Rg), Te = Tp * (1 + Rk), Ta = Ra;
      if (Te > 0.96) Te = 0.96;
      if (Ta > (1 - Te) * 0.7) Ta = (1 - Te) * 0.7;
      if (Ta < 0.002) Ta = 0.002;
      var eps = 1 / Ta;
      for (var i = 0; i < 16; i++) eps = (1 - Math.exp(-eps * (1 - Te))) / Ta;
      var w = PI / Tp, s = Math.sin(w * Te), c = Math.cos(w * Te);
      var ex = Math.exp(-eps * (1 - Te));
      var Ir = -1 / eps + (1 - Te) * ex / (eps * Ta);
      var lo = -5, hi = 40, flo = 0;
      // f(a) = Iopen(a) + Ir, decreasing in a over this range
      function f(a) { return -(a * s - w * c + w * Math.exp(-a * Te)) / (s * (a * a + w * w)) + Ir; }
      flo = f(lo);
      for (var k = 0; k < 40; k++) {
        var m = 0.5 * (lo + hi), fm = f(m);
        if ((fm > 0) === (flo > 0)) { lo = m; flo = fm; } else hi = m;
      }
      var al = 0.5 * (lo + hi);
      st.lfTe = Te; st.lfW = w; st.lfA = al; st.lfEps = eps;
      st.lfE0 = -1 / (Math.exp(al * Te) * s);
      st.lfRet = 1 / (eps * Ta); st.lfShift = ex;
      // loudness compensation: pressed voices are louder in reality but have much more HF; keep perceived level even
      st.lfAmp = 0.55 + 0.45 * Math.sqrt(Rd / 2.7) + 0.25 * (1 - Rd / 2.7);
    }

    function create(rate, seed) {
      rate = rate || 44100;
      var st = {
        rate: rate, frame: 0, rs: ((seed >>> 0) * 2654435761 + 12345) | 0 || 1,
        set: { tenseness: 0.6, breath: 0.15, tractSize: 1.0, vibRate: 5.5, vibDepth: 35, glide: 60, volume: 0.8, room: 0.15 },
        queue: [], nextT: Infinity,
        // ctrl smoothing
        tgt: new Float64Array(NK), s1: new Float64Array(NK), s2: new Float64Array(NK), coef: new Float64Array(NK),
        seq: null, seqIdx: 0, seqLeft: 0, stopAt: -1, tick: 0,
        // tract
        R: new Float64Array(N), L: new Float64Array(N), oR: new Float64Array(N + 1), oL: new Float64Array(N + 1),
        d: new Float64Array(N), kA: new Float64Array(N + 1), kB: new Float64Array(N + 1), fade: new Float64Array(N),
        aA: new Float64Array(3), aB: new Float64Array(3),   // velum junction areas (left, right, nose) start/end of tick
        nR: new Float64Array(NN), nL: new Float64Array(NN), noR: new Float64Array(NN + 1), noL: new Float64Array(NN + 1),
        nd: new Float64Array(NN), nkA: new Float64Array(NN + 1), nkB: new Float64Array(NN + 1), nfade: new Float64Array(NN),
        velumD: 0, rt: RT0, ratio: RT0 / rate, rtSet: 0, tph: 0,
        h0: 0, h1: 0, h2: 0, h3: 0, wb: 0, wb2: 0, wbc: 0.98, wbT: 0, wbG: 0,
        lpc: new Float64Array(10), lpz: new Float64Array(8),     // decimation filter (2 biquads)
        nzc: new Float64Array(11), nzz: new Float64Array(9),     // noise filters: [0..4] asp band, [5..9] fric high
        // constriction / turbulence / burst
        turbIdx: 30, turbAmp: 0, closed: false, closedMs: 0, closeIdx: 40, burstEnv: 0, burstAmp: 0, burstIdx: 40,
        burstDecay: 0.999,
        // glottis
        gph: 0, gInc: 0, jit: 1, shim: 1, lfTe: 0.7, lfW: 6, lfA: 2, lfEps: 20, lfE0: 1, lfRet: 1, lfShift: 0, lfAmp: 1,
        pCur: Math.log(220) / Math.LN2, pFrom: 0, pTo: Math.log(220) / Math.LN2, pPos: 0, pLen: 0, pSet: false,
        drift: 0, driftT: 0, driftCnt: 0, f0: 220,
        vibOn: 0, vEnv: 0, vFrom: 0, vPos: 0, vLen: 1, vPh: 0, vRateN: 0, vRateT: 0,
        // loudness
        gCur: 0, gFrom: 0, gTo: 0, gPos: 0, gLen: 0, acc: 0, accEnv: 0, accAtt: 0, vol: 0.8,
        voiceA: 1, voiceB: 1,
        // output
        dcX: 0, dcY: 0, dcR: 0, eqc: new Float64Array(5), eqz: new Float64Array(4), limEnv: 0, limRel: 0, limAtt: 0, outScale: 9.0, nanReset: false,
        // reverb
        rvPre: null, rvPreN: 0, rvPreW: 0, rvAp1: null, rvAp2: null, rvAp1W: 0, rvAp2W: 0,
        rvD: [], rvN: new Int32Array(4), rvW: new Int32Array(4), rvG: new Float64Array(4), rvLp: new Float64Array(4),
        rvDamp: 0.3, room: 0.15,
        // meters
        scope: new Float32Array(2048), scW: 0, sumSq: 0, sumN: 0
      };
      var i;
      for (i = 0; i < NK; i++) { st.tgt[i] = st.s1[i] = st.s2[i] = NEUTRAL[i]; st.coef[i] = 1 - Math.exp(-CT / (rate * T90[i] / 1000 / 3.9)); }
      // reverb buffers
      st.rvPreN = Math.round(rate * 0.009); st.rvPre = new Float64Array(st.rvPreN);
      var ap1 = Math.round(rate * 0.0047), ap2 = Math.round(rate * 0.0016);
      st.rvAp1 = new Float64Array(ap1); st.rvAp2 = new Float64Array(ap2);
      var ms = [29.7, 37.1, 41.3, 47.9];
      for (i = 0; i < 4; i++) {
        st.rvN[i] = Math.round(rate * ms[i] / 1000);
        st.rvD.push(new Float64Array(st.rvN[i]));
      }
      st.dcR = Math.exp(-TWO_PI * 25 / rate);
      // presence: +4 dB peaking at 2.5 kHz, broad (a little "singer's formant", helps F2/F3 clarity)
      (function (c, f, q, gdb) {
        var A = Math.pow(10, gdb / 40), w = TWO_PI * f / rate, al = Math.sin(w) / (2 * q), cs = Math.cos(w), a0 = 1 + al / A;
        c[0] = (1 + al * A) / a0; c[1] = -2 * cs / a0; c[2] = (1 - al * A) / a0; c[3] = -2 * cs / a0; c[4] = (1 - al / A) / a0;
      })(st.eqc, Math.min(2500, rate * 0.2), 0.7, 4);
      st.limAtt = 1 - Math.exp(-1 / (rate * 0.0008));
      st.limRel = 1 - Math.exp(-1 / (rate * 0.08));
      st.burstDecay = Math.exp(-1 / (RT0 * 0.006));
      setRoom(st, st.set.room);
      lfSetup(st, st.set.tenseness);
      // initial tract shape
      st.velumD = shape(st.s2, st.d);
      updateTractRate(st);
      computeK(st, st.kB, st.aB);
      st.kA.set(st.kB); st.aA.set(st.aB);
      st.nkA.set(st.nkB);
      st.tick = 0;
      return st;
    }

    function setRoom(st, room) {
      st.room = clamp01(room);
      // decay time 0.35 .. 0.9 s with room
      var rt60 = 0.35 + 0.55 * st.room;
      for (var i = 0; i < 4; i++) st.rvG[i] = Math.pow(10, -3 * st.rvN[i] / (rt60 * st.rate));
    }

    function updateTractRate(st) {
      var len = st.set.tractSize * (1 + 0.1 * st.s2[K_LR]);
      var rt = RT0 / len;
      st.rt = rt; st.ratio = rt / st.rate;
      if (Math.abs(rt - st.rtSet) > 0.5) {
        st.rtSet = rt;
        var fc = Math.min(0.45 * st.rate, 20000);
        bqLow(st.lpc, 0, fc, 0.5412, rt);
        bqLow(st.lpc, 5, fc, 1.3066, rt);
        bqBand(st.nzc, 0, 1100, 0.6, rt);      // aspiration colour
        bqBand(st.nzc, 5, 3000, 0.45, rt);     // turbulence colour (~1..8 kHz)
        st.nzc[10] = Math.exp(-TWO_PI * 7000 / rt);   // + one-pole low-pass
        st.burstDecay = Math.exp(-1 / (rt * 0.005));
        st.wbc = Math.exp(-TWO_PI * 250 / rt);   // wall radiation (voice bar) low-pass
      }
    }

    // reflection coefficients + losses from st.d / st.velumD into k (N+1) and velum areas a(3); nose k into st.nkB
    function computeK(st, k, a) {
      var d = st.d, fade = st.fade, prevA = d[0] * d[0] + 1e-6;
      for (var i = 0; i < N; i++) {
        var di = d[i], A = di * di + 1e-6;
        if (i > 0) k[i] = (prevA - A) / (prevA + A);
        // wall/viscous losses: a little everywhere, more in narrow passages
        fade[i] = 1 - 0.0011 - 0.006 / (1 + 12 * di * di);
        prevA = A;
      }
      k[0] = 0; k[N] = 0;
      a[0] = d[VJ - 1] * d[VJ - 1] + 1e-6; a[1] = d[VJ] * d[VJ] + 1e-6;
      var vd = st.velumD; a[2] = vd * vd + 1e-6;
      var nd = st.nd, nk = st.nkB;
      nd[0] = vd;
      for (var j = 1; j < NN; j++) nd[j] = noseRest[j];
      var pa = a[2];
      for (j = 1; j < NN; j++) {
        var na = nd[j] * nd[j] + 1e-6;
        nk[j] = (pa - na) / (pa + na);
        pa = na;
      }
      nk[0] = 0; nk[NN] = 0;
    }

    function ctrlTick(st) {
      var i;
      // stop: after the fade, relax the tract to neutral
      if (st.stopAt >= 0 && st.frame >= st.stopAt) {
        st.stopAt = -1; st.seq = null;
        for (i = 0; i < NK; i++) st.tgt[i] = NEUTRAL[i];
      }
      // sequence
      if (st.seq) {
        st.seqLeft -= CT;
        while (st.seq && st.seqLeft <= 0 && st.seqIdx < st.seq.length - 1) {
          st.seqIdx++;
          loadSeg(st, st.seq[st.seqIdx]);
          st.seqLeft += segLen(st, st.seq[st.seqIdx]);
        }
      }
      var s1 = st.s1, s2 = st.s2, tg = st.tgt, cf = st.coef;
      for (i = 0; i < NK; i++) {
        s1[i] += cf[i] * (tg[i] - s1[i]);
        s2[i] += cf[i] * (s1[i] - s2[i]);
      }
      updateTractRate(st);
      // previous end becomes the new start
      var t;
      t = st.kA; st.kA = st.kB; st.kB = t;
      t = st.aA; st.aA = st.aB; st.aB = t;
      t = st.nkA; st.nkA = st.nkB; st.nkB = t;
      st.velumD = shape(s2, st.d);
      computeK(st, st.kB, st.aB);
      // tightest constriction (oral region), turbulence and bursts
      var d = st.d, mi = 8, md = 99;
      for (i = 8; i < N; i++) if (d[i] < md) md = d[i];
      for (i = N - 1; i >= 8; i--) if (d[i] <= md * 1.05 + 0.005) { mi = i; break; }   // downstream end of it
      var fr = s2[K_FR];
      var cons = smoothstep(0.004, 0.06, md) * (0.3 + 0.7 * (1 - smoothstep(0.15, 1.0, md)));
      st.turbAmp = fr * cons;
      st.wbT = 0.15 * (1 - smoothstep(0.02, 0.4, md));   // voice bar only while the mouth is (nearly) closed
      st.turbIdx = mi < N - 1 ? mi + 1 : N - 1;
      var msTick = CT * 1000 / st.rate;
      if (md < 0.04) {
        if (!st.closed) { st.closed = true; st.closedMs = 0; }
        st.closedMs += msTick; st.closeIdx = mi;
      } else if (st.closed && md > 0.07) {
        st.closed = false;
        var pr = smoothstep(0, 30, st.closedMs);
        var bf = (st.seq && st.seq[st.seqIdx] && st.seq[st.seqIdx].burst === false) ? 0.15 : 1;
        var amp = pr * (1 - s2[K_VE]) * bf;
        if (amp > 0.01) {
          st.burstAmp = amp; st.burstEnv = 1;
          st.burstIdx = st.closeIdx < N - 1 ? st.closeIdx + 1 : N - 1;
        }
      }
      st.voiceA = st.voiceB; st.voiceB = s2[K_VO];
    }

    function segLen(st, seg) {
      var ms = seg && +seg.dur; if (!(ms > 0)) ms = 0;
      return ms * st.rate / 1000;
    }
    function loadSeg(st, seg) {
      var c = seg && seg.ctrl; if (!c) return;
      for (var i = 0; i < NK; i++) {
        var v = c[KEYS[i]];
        if (typeof v === 'number' && v === v) st.tgt[i] = clamp01(v);
      }
    }

    function applyEvent(st, ev) {
      var r = st.rate, v;
      switch (ev.type) {
        case 'seq':
          if (!ev.segs || !ev.segs.length) return;
          st.seq = ev.segs; st.seqIdx = 0; st.stopAt = -1;
          loadSeg(st, ev.segs[0]);
          st.seqLeft = segLen(st, ev.segs[0]);
          st.tick = 0;   // run a control tick right now so the move starts at this frame
          return;
        case 'pitch':
          v = +ev.hz; if (!(v > 20 && v < 4000)) return;
          var to = Math.log(v) / Math.LN2;
          var gl = ev.glide == null ? st.set.glide : +ev.glide;
          if (!(gl > 0) || !st.pSet) { st.pCur = st.pTo = to; st.pLen = 0; st.pPos = 0; }
          else { st.pFrom = st.pCur; st.pTo = to; st.pPos = 0; st.pLen = gl * r / 1000; }
          st.pSet = true;
          return;
        case 'gain':
          v = +ev.value; if (!(v === v)) return; v = v < 0 ? 0 : (v > 1.5 ? 1.5 : v);
          var ms = +ev.ms; if (!(ms >= 4)) ms = 4;
          st.gFrom = st.gCur; st.gTo = v; st.gPos = 0; st.gLen = ms * r / 1000;
          if (v > 0) st.stopAt = -1;
          return;
        case 'accent':
          v = +ev.amount; if (!(v === v)) v = 1;
          st.acc = clamp01(v); st.accAtt = 1;
          return;
        case 'vib':
          var on = ev.on ? 1 : 0;
          if (on !== st.vibOn) { st.vibOn = on; st.vFrom = st.vEnv; st.vPos = 0; st.vLen = 0.15 * r; }
          return;
        case 'set':
          if (!SET_KEYS[ev.key]) return;
          v = +ev.value; if (!(v === v)) return;
          if (ev.key === 'tractSize') v = v < 0.7 ? 0.7 : (v > 1.3 ? 1.3 : v);
          st.set[ev.key] = v;
          if (ev.key === 'room') setRoom(st, v);
          return;
        case 'stop':
          st.gFrom = st.gCur; st.gTo = 0; st.gPos = 0; st.gLen = 0.015 * r;
          st.stopAt = st.frame + Math.round(0.02 * r);
          st.acc = 0; st.burstEnv = 0;
          return;
      }
    }

    function event(st, ev) {
      if (!ev || typeof ev.type !== 'string') return;
      var t = +ev.t; if (!(t === t)) t = st.frame;
      var q = st.queue, i = q.length;
      while (i > 0 && q[i - 1]._t > t) i--;
      ev._t = t;
      q.splice(i, 0, ev);
      st.nextT = q[0]._t;
    }

    function process(st, out, n) {
      var R = st.R, L = st.L, oR = st.oR, oL = st.oL, kA = st.kA, kB = st.kB, fade = st.fade;
      var nR = st.nR, nL = st.nL, noR = st.noR, noL = st.noL, nfade = 0.993;
      var lpc = st.lpc, lpz = st.lpz, nzc = st.nzc, nzz = st.nzz;
      var rate = st.rate, set = st.set;
      var j, i;
      if (st.nanReset) {
        R.fill(0); L.fill(0); oR.fill(0); oL.fill(0); nR.fill(0); nL.fill(0); noR.fill(0); noL.fill(0);
        lpz.fill(0); nzz.fill(0); st.eqz.fill(0); st.h0 = st.h1 = st.h2 = st.h3 = 0; st.dcX = st.dcY = 0; st.limEnv = 0;
        for (i = 0; i < 4; i++) st.rvD[i].fill(0);
        st.rvPre.fill(0); st.rvAp1.fill(0); st.rvAp2.fill(0); st.rvLp.fill(0);
        st.nanReset = false;
      }
      for (j = 0; j < n; j++) {
        // ---- events at this exact frame ----
        if (st.frame >= st.nextT) {
          var q = st.queue;
          while (q.length && q[0]._t <= st.frame) applyEvent(st, q.shift());
          st.nextT = q.length ? q[0]._t : Infinity;
        }
        // ---- control tick ----
        if (st.tick <= 0) {
          ctrlTick(st); st.tick = CT;
          kA = st.kA; kB = st.kB;
        }
        var frac = 1 - st.tick / CT; st.tick--;
        // ---- per-sample controls ----
        // pitch glide (log2 Hz)
        if (st.pPos < st.pLen) {
          st.pPos++;
          var gx = st.pPos / st.pLen;
          st.pCur = st.pFrom + (st.pTo - st.pFrom) * gx * gx * (3 - 2 * gx);
        } else st.pCur = st.pTo;
        // slow natural drift: smoothed random, ~ +-3 cents
        if (--st.driftCnt <= 0) { st.driftCnt = Math.round(rate * 0.12); st.driftT = rnd(st) * 3; st.vRateT = rnd(st) * 0.05; }
        st.drift += (st.driftT - st.drift) * 0.0004;
        st.vRateN += (st.vRateT - st.vRateN) * 0.0002;
        // vibrato
        if (st.vPos < st.vLen) {
          st.vPos++;
          var vx = st.vPos / st.vLen;
          st.vEnv = st.vFrom + (st.vibOn - st.vFrom) * vx * vx * (3 - 2 * vx);
        }
        st.vPh += set.vibRate * (1 + st.vRateN) / rate; if (st.vPh >= 1) st.vPh -= 1;
        var cents = st.drift + (st.vEnv > 0 ? set.vibDepth * st.vEnv * Math.sin(TWO_PI * st.vPh) : 0);
        var f0 = Math.pow(2, st.pCur + cents / 1200);
        st.f0 = f0;
        // pulse energy is constant, so higher notes would get ~3 dB/octave louder; take back half of that
        var pComp = Math.pow(2, -0.25 * (st.pCur - 7.78136));   // 7.78136 = log2(220)
        // loudness
        if (st.gPos < st.gLen) {
          st.gPos++;
          var ggx = st.gPos / st.gLen;
          st.gCur = st.gFrom + (st.gTo - st.gFrom) * ggx * ggx * (3 - 2 * ggx);
        } else st.gCur = st.gTo;
        if (st.accAtt > 0) { st.accEnv += (st.acc - st.accEnv) * (1 - Math.exp(-1 / (rate * 0.006))); if (st.accEnv >= st.acc * 0.98) st.accAtt = 0; }
        else st.accEnv *= 1 - 1 / (rate * 0.18);
        var gain = st.gCur * (1 + 0.45 * st.accEnv);
        st.vol += (set.volume - st.vol) * (1 - Math.exp(-1 / (rate * 0.02)));
        var voice = st.voiceA + (st.voiceB - st.voiceA) * frac;
        var s2 = st.s2;
        var aspAmt = s2[K_AS], breath = set.breath, tense = set.tenseness;
        var turbAmp = st.turbAmp * gain, ti = st.turbIdx;
        var vjA0 = st.aA[0] + (st.aB[0] - st.aA[0]) * frac;
        var vjA1 = st.aA[1] + (st.aB[1] - st.aA[1]) * frac;
        var vjA2 = st.aA[2] + (st.aB[2] - st.aA[2]) * frac;
        var nk1 = st.nkA[1] + (st.nkB[1] - st.nkA[1]) * frac;
        var vjS = 2 / (vjA0 + vjA1 + vjA2);
        var inc = f0 / st.rt;
        st.wbG += (st.wbT - st.wbG) * 0.02; var wbG = st.wbG;
        // ---- tract steps ----
        st.tph += st.ratio;
        while (st.tph >= 1) {
          st.tph -= 1;
          // glottis
          st.gph += inc * st.jit;
          if (st.gph >= 1) {
            st.gph -= 1; if (st.gph >= 1) st.gph = 0;
            lfSetup(st, tense);
            st.jit = 1 + 0.0025 * rnd(st);
            st.shim = 1 + 0.03 * rnd(st);
          }
          var t = st.gph, gv, gopen;
          if (t < st.lfTe) {
            gv = st.lfE0 * Math.exp(st.lfA * t) * Math.sin(st.lfW * t);
            var so = Math.sin(PI * t / st.lfTe); gopen = so * so;
          } else {
            gv = (st.lfShift - Math.exp(-st.lfEps * (t - st.lfTe))) * st.lfRet;
            gopen = 0;
          }
          // noise sources
          var w1 = rnd(st), w2 = rnd(st);
          var na = nzc[0] * w1 + nzc[1] * nzz[0] + nzc[2] * nzz[1] - nzc[3] * nzz[2] - nzc[4] * nzz[3];
          nzz[1] = nzz[0]; nzz[0] = w1; nzz[3] = nzz[2]; nzz[2] = na;
          var nf = nzc[5] * w2 + nzc[6] * nzz[4] + nzc[7] * nzz[5] - nzc[8] * nzz[6] - nzc[9] * nzz[7];
          nzz[5] = nzz[4]; nzz[4] = w2; nzz[7] = nzz[6]; nzz[6] = nf;
          nf = nzz[8] = nf + nzc[10] * (nzz[8] - nf);
          var src = gain * (0.075 * pComp * voice * st.shim * st.lfAmp * gv
            + na * (0.05 * aspAmt + 0.022 * breath * voice * (0.15 + 0.85 * gopen) + 0.004 * (1 - tense) * voice));
          src += 1e-18;   // keep the waveguide out of denormal range
          // turbulence (+ burst) at the constriction
          var flow = 1 - 0.55 * voice + 0.55 * voice * gopen;
          var turb = nf * turbAmp * flow * 0.034;
          var burst = 0;
          if (st.burstEnv > 0.0005) { burst = nf * st.burstEnv * st.burstAmp * gain * 0.11; st.burstEnv *= st.burstDecay; }
          else st.burstEnv = 0;
          // junctions
          oR[0] = L[0] * 0.75 + src;
          oL[N] = R[N - 1] * -0.85;
          for (i = 1; i < N; i++) {
            if (i === VJ) continue;
            var k = kA[i] + (kB[i] - kA[i]) * frac;
            var wv = k * (R[i - 1] + L[i]);
            oR[i] = R[i - 1] - wv;
            oL[i] = L[i] + wv;
          }
          // velum 3-port
          var P = (R[VJ - 1] + L[VJ] + nL[0]) * vjS;
          oL[VJ] = vjA0 * P - R[VJ - 1];
          oR[VJ] = vjA1 * P - L[VJ];
          noR[0] = vjA2 * P - nL[0];
          // noise enters the wave travelling out of the constriction (not back into it, where it would ring)
          if (turb !== 0) oR[ti] += turb;
          if (burst !== 0) oR[st.burstIdx] += burst;
          for (i = 0; i < N; i++) { R[i] = oR[i] * fade[i]; L[i] = oL[i + 1] * fade[i]; }
          // nose
          noL[NN] = nR[NN - 1] * -0.85;
          var nkB = st.nkB;
          for (i = 1; i < NN; i++) {
            var wn = (i === 1 ? nk1 : nkB[i]) * (nR[i - 1] + nL[i]);
            noR[i] = nR[i - 1] - wn;
            noL[i] = nL[i] + wn;
          }
          for (i = 0; i < NN; i++) { nR[i] = noR[i] * nfade; nL[i] = noL[i + 1] * nfade; }
          // throat-wall radiation: a faint low-passed copy of the pharynx flow; audible only as the "voice bar"
          // while the mouth is closed (b, d, g), masked otherwise
          st.wb = (R[10] - L[10]) + st.wbc * (st.wb - (R[10] - L[10]));
          st.wb2 = st.wb + st.wbc * (st.wb2 - st.wb);
          var y = R[N - 1] + 0.7 * nR[NN - 1] + wbG * st.wb2;
          // decimation low-pass (2 biquads)
          var y1 = lpc[0] * y + lpc[1] * lpz[0] + lpc[2] * lpz[1] - lpc[3] * lpz[2] - lpc[4] * lpz[3];
          lpz[1] = lpz[0]; lpz[0] = y; lpz[3] = lpz[2]; lpz[2] = y1;
          var y2 = lpc[5] * y1 + lpc[6] * lpz[4] + lpc[7] * lpz[5] - lpc[8] * lpz[6] - lpc[9] * lpz[7];
          lpz[5] = lpz[4]; lpz[4] = y1; lpz[7] = lpz[6]; lpz[6] = y2;
          st.h3 = st.h2; st.h2 = st.h1; st.h1 = st.h0; st.h0 = y2;
        }
        // ---- resample (Catmull-Rom between h2 and h1) ----
        var mu = st.tph, x0 = st.h3, x1 = st.h2, x2 = st.h1, x3 = st.h0;
        var c1 = 0.5 * (x2 - x0), c2 = x0 - 2.5 * x1 + 2 * x2 - 0.5 * x3, c3 = 0.5 * (x3 - x0) + 1.5 * (x1 - x2);
        var s = ((c3 * mu + c2) * mu + c1) * mu + x1;
        // ---- output chain ----
        var dc = s - st.dcX + st.dcR * st.dcY; st.dcX = s; st.dcY = dc;
        var eqc = st.eqc, eqz = st.eqz;
        var eq = eqc[0] * dc + eqc[1] * eqz[0] + eqc[2] * eqz[1] - eqc[3] * eqz[2] - eqc[4] * eqz[3];
        eqz[1] = eqz[0]; eqz[0] = dc; eqz[3] = eqz[2]; eqz[2] = eq; dc = eq;
        var o = dc * st.outScale * st.vol;
        o += reverb(st, o);
        // limiter: fast peak follower, then a soft knee clipper for anything left
        var ao = o < 0 ? -o : o;
        st.limEnv += (ao > st.limEnv ? st.limAtt : st.limRel) * (ao - st.limEnv);
        if (st.limEnv > 0.8) o *= 0.8 / st.limEnv;
        ao = o < 0 ? -o : o;
        if (ao > 0.7) { var sc = 0.7 + 0.3 * Math.tanh((ao - 0.7) / 0.3); o = o < 0 ? -sc : sc; }
        if (o !== o) { o = 0; st.nanReset = true; }
        out[j] = o;
        st.scope[st.scW] = o; st.scW = (st.scW + 1) & 2047;
        st.sumSq += o * o; st.sumN++;
        st.frame++;
      }
    }

    function reverb(st, x) {
      // pre-delay -> two allpass diffusers -> 4-line FDN (Hadamard) with damping
      if (st.room <= 0.001) return 0;
      var pre = st.rvPre, pw = st.rvPreW;
      var xi = pre[pw]; pre[pw] = x; st.rvPreW = pw + 1 >= st.rvPreN ? 0 : pw + 1;
      var a1 = st.rvAp1, a1w = st.rvAp1W, v = a1[a1w], u = xi + 0.6 * v; a1[a1w] = u; xi = v - 0.6 * u;
      st.rvAp1W = a1w + 1 >= a1.length ? 0 : a1w + 1;
      var a2 = st.rvAp2, a2w = st.rvAp2W; v = a2[a2w]; u = xi + 0.6 * v; a2[a2w] = u; xi = v - 0.6 * u;
      st.rvAp2W = a2w + 1 >= a2.length ? 0 : a2w + 1;
      var D = st.rvD, W = st.rvW, Nn = st.rvN, G = st.rvG, LP = st.rvLp, dmp = st.rvDamp;
      var o0 = D[0][W[0]], o1 = D[1][W[1]], o2 = D[2][W[2]], o3 = D[3][W[3]];
      LP[0] += (1 - dmp) * (o0 - LP[0]); LP[1] += (1 - dmp) * (o1 - LP[1]);
      LP[2] += (1 - dmp) * (o2 - LP[2]); LP[3] += (1 - dmp) * (o3 - LP[3]);
      var l0 = LP[0] * G[0], l1 = LP[1] * G[1], l2 = LP[2] * G[2], l3 = LP[3] * G[3];
      var h0 = 0.5 * (l0 + l1 + l2 + l3), h1 = 0.5 * (l0 - l1 + l2 - l3);
      var h2 = 0.5 * (l0 + l1 - l2 - l3), h3 = 0.5 * (l0 - l1 - l2 + l3);
      D[0][W[0]] = xi + h0; D[1][W[1]] = xi + h1; D[2][W[2]] = xi + h2; D[3][W[3]] = xi + h3;
      for (var i = 0; i < 4; i++) { W[i]++; if (W[i] >= Nn[i]) W[i] = 0; }
      return st.room * 0.45 * (o0 - o1 + o2 - o3) * 0.5;
    }

    function meter(st, m) {
      if (!m) m = { diam: new Float32Array(N), nose: new Float32Array(NN), velum: 0, f0: 0, rms: 0, scope: new Float32Array(1024), ctrl: {} };
      var i;
      for (i = 0; i < N; i++) m.diam[i] = st.d[i];
      for (i = 0; i < NN; i++) m.nose[i] = st.nd[i];
      m.velum = st.s2[K_VE];
      var audible = st.gCur > 0.02 && st.s2[K_VO] > 0.3;
      m.f0 = audible ? st.f0 : 0;
      m.rms = st.sumN ? Math.sqrt(st.sumSq / st.sumN) : 0;
      st.sumSq = 0; st.sumN = 0;
      if (m.scope) {
        var len = m.scope.length, r = (st.scW - len) & 2047;
        for (i = 0; i < len; i++) m.scope[i] = st.scope[(r + i) & 2047];
      }
      if (!m.ctrl) m.ctrl = {};
      for (i = 0; i < NK; i++) m.ctrl[KEYS[i]] = st.s2[i];
      m.gain = st.gCur; m.vib = st.vEnv; m.frame = st.frame;
      return m;
    }

    function diameters(ctrl) {
      var c = new Float64Array(NK), d = new Float64Array(N);
      for (var i = 0; i < NK; i++) { var v = ctrl && ctrl[KEYS[i]]; c[i] = typeof v === 'number' ? v : NEUTRAL[i]; }
      shape(c, d);
      return Float32Array.from(d);
    }

    var neutralObj = {};
    for (var q = 0; q < NK; q++) neutralObj[KEYS[q]] = NEUTRAL[q];

    return {
      create: create, event: event, process: process, meter: meter, diameters: diameters,
      KEYS: KEYS, NEUTRAL: neutralObj, N: N, NOSE_N: NN, VELUM_AT: VJ, TRACT_RATE: RT0
    };
  };

  WP.dsp = WP.dspFactory();
})();
