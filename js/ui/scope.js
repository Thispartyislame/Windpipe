// Windpipe scope, spectrum (with LPC envelope and F1/F2 markers) and pitch readout.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};

  // ---------------- oscilloscope ----------------
  var scope = ui.scope = {};
  var persist = null; // last drawn trace for a soft phosphor afterglow
  scope.init = function (cv) { scope.canvas = cv; };
  scope.draw = function (m) {
    if (!scope.canvas) return;
    var f = ui.fitCanvas(scope.canvas);
    scope.render(f.ctx, f.w, f.h, m);
  };
  scope.render = function (ctx, w, h, m) {
    ctx.clearRect(0, 0, w, h);
    grid(ctx, w, h, 8, 4);
    var cy = h / 2;
    ctx.strokeStyle = 'rgba(63,224,255,0.18)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, Math.round(cy) + 0.5); ctx.lineTo(w, Math.round(cy) + 0.5); ctx.stroke();
    var buf = m && m.scope;
    if (!buf || !buf.length) { persist = null; return; }
    var rate = (WP.voice && WP.voice.rate) || 44100;
    // window: about 3 periods of f0 (or 12 ms for unvoiced), capped at half the buffer
    var span = m.f0 > 40 ? Math.round(rate / m.f0 * 3) : Math.round(rate * 0.012);
    span = Math.max(64, Math.min(buf.length >> 1, span));
    // trigger: last rising zero crossing that leaves room for the window, with a small hysteresis
    var start = 0, peak = 0, i;
    for (i = 0; i < buf.length; i++) { var a = Math.abs(buf[i]); if (a > peak) peak = a; }
    var hyst = peak * 0.05;
    for (i = buf.length - span - 1; i > 1; i--) {
      if (buf[i - 1] < 0 && buf[i] >= 0) {
        var ok = false;
        for (var j = i - 1; j > Math.max(0, i - 40); j--) if (buf[j] < -hyst) { ok = true; break; }
        if (ok) { start = i; break; }
      }
    }
    var gain = Math.min(8, 0.42 / Math.max(peak, 0.02)) * (h / 2);
    var pts = new Float32Array(span * 2 > 4000 ? 4000 : span * 2), stride = Math.max(1, Math.ceil(span / 2000));
    var k = 0;
    for (i = 0; i < span && k < pts.length; i += stride) {
      pts[k++] = i / (span - 1) * w;
      pts[k++] = cy - buf[start + i] * gain;
    }
    // afterglow of the previous frame
    if (persist) trace(ctx, persist, persist.n, 'rgba(63,224,255,0.12)', 3);
    trace(ctx, pts, k, 'rgba(63,224,255,0.22)', 4);
    trace(ctx, pts, k, 'rgba(140,240,255,0.95)', 1.25);
    persist = pts; persist.n = k;
  };
  function trace(ctx, pts, k, color, width) {
    ctx.beginPath();
    for (var i = 0; i < k; i += 2) { if (i === 0) ctx.moveTo(pts[i], pts[i + 1]); else ctx.lineTo(pts[i], pts[i + 1]); }
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
  }
  function grid(ctx, w, h, nx, ny) {
    ctx.strokeStyle = 'rgba(120,150,180,0.07)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (var x = 1; x < nx; x++) { var gx = Math.round(x * w / nx) + 0.5; ctx.moveTo(gx, 0); ctx.lineTo(gx, h); }
    for (var y = 1; y < ny; y++) { var gy = Math.round(y * h / ny) + 0.5; ctx.moveTo(0, gy); ctx.lineTo(w, gy); }
    ctx.stroke();
  }

  // ---------------- spectrum ----------------
  var spec = ui.spectrum = {};
  var N = 1024, FMIN = 60, FMAX = 6000;
  var re = new Float32Array(N), im = new Float32Array(N), win = new Float32Array(N), mag = new Float32Array(N / 2);
  var smooth = new Float32Array(N / 2);
  for (var wi = 0; wi < N; wi++) win[wi] = 0.5 - 0.5 * Math.cos(2 * Math.PI * wi / (N - 1));
  function fft(re, im) {
    var n = re.length, i, j = 0, k, t;
    for (i = 1; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len, wr = Math.cos(ang), wim = Math.sin(ang);
      for (i = 0; i < n; i += len) {
        var cr = 1, ci = 0;
        for (k = 0; k < len / 2; k++) {
          var a = i + k, b = a + len / 2;
          var xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          var ncr = cr * wr - ci * wim; ci = cr * wim + ci * wr; cr = ncr;
        }
      }
    }
  }
  spec._fft = fft;

  // LPC formant estimate: decimate to ~11 kHz, pre-emphasis, Hamming, autocorrelation, Levinson (order 10),
  // then peaks of the all-pole envelope. Returns {f1, f2, env: Float32Array(nBins) dB, fs}.
  spec.lpc = function (buf, rate) {
    var D = Math.max(1, Math.round(rate / 11025)), fs = rate / D;
    var M = Math.floor(buf.length / D), x = new Float64Array(M), i, j;
    for (i = 0; i < M; i++) { var s = 0; for (j = 0; j < D; j++) s += buf[i * D + j]; x[i] = s / D; }
    for (i = M - 1; i > 0; i--) x[i] -= 0.94 * x[i - 1];
    for (i = 0; i < M; i++) x[i] *= 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (M - 1));
    var P = 10, r = new Float64Array(P + 1);
    for (var lag = 0; lag <= P; lag++) { var acc = 0; for (i = lag; i < M; i++) acc += x[i] * x[i - lag]; r[lag] = acc; }
    if (r[0] <= 1e-9) return null;
    r[0] *= 1.0001;
    var aa = new Float64Array(P + 1), tmp = new Float64Array(P + 1), err = r[0];
    aa[0] = 1;
    for (i = 1; i <= P; i++) {
      var kk = -r[i];
      for (j = 1; j < i; j++) kk -= aa[j] * r[i - j];
      kk /= err;
      for (j = 0; j <= i; j++) tmp[j] = aa[j];
      for (j = 1; j < i; j++) aa[j] = tmp[j] + kk * tmp[i - j];
      aa[i] = kk;
      err *= 1 - kk * kk;
      if (err <= 0) return null;
    }
    var nb = 256, env = new Float32Array(nb), freqs = new Float32Array(nb);
    for (var b = 0; b < nb; b++) {
      var fr = b / (nb - 1) * Math.min(5000, fs / 2), om = 2 * Math.PI * fr / fs, rr = 0, ii = 0;
      for (j = 0; j <= P; j++) { rr += aa[j] * Math.cos(om * j); ii -= aa[j] * Math.sin(om * j); }
      env[b] = -10 * Math.log10(rr * rr + ii * ii + 1e-12);
      freqs[b] = fr;
    }
    var peaks = [];
    for (b = 1; b < nb - 1; b++) if (env[b] > env[b - 1] && env[b] >= env[b + 1] && freqs[b] > 180) peaks.push(freqs[b]);
    return { f1: peaks[0] || 0, f2: peaks[1] || 0, peaks: peaks, env: env, freqs: freqs };
  };

  var fmt = { f1: 0, f2: 0 };
  spec.init = function (cv) { spec.canvas = cv; };
  spec.draw = function (m) {
    if (!spec.canvas) return;
    var f = ui.fitCanvas(spec.canvas);
    spec.render(f.ctx, f.w, f.h, m);
  };
  function xOf(fr, w) { return Math.log(fr / FMIN) / Math.log(FMAX / FMIN) * w; }
  spec.render = function (ctx, w, h, m) {
    ctx.clearRect(0, 0, w, h);
    var top = 18, bot = h - 14, ph = bot - top;
    // frequency grid
    ctx.font = '9px ui-monospace, Menlo, Consolas, monospace'; ctx.textBaseline = 'alphabetic';
    [100, 200, 500, 1000, 2000, 5000].forEach(function (fr) {
      var x = Math.round(xOf(fr, w)) + 0.5;
      ctx.strokeStyle = 'rgba(120,150,180,0.08)'; ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bot); ctx.stroke();
      ctx.fillStyle = 'rgba(120,150,180,0.45)';
      ctx.fillText(fr >= 1000 ? (fr / 1000) + 'k' : String(fr), x + 2, h - 3);
    });
    var buf = m && m.scope;
    if (!buf || buf.length < N) return;
    var rate = (WP.voice && WP.voice.rate) || 44100;
    var off = buf.length - N, i;
    var level = 0; for (i = 0; i < N; i++) level += buf[off + i] * buf[off + i];
    level = Math.sqrt(level / N);
    if (level < 2e-4) { fmt.f1 = fmt.f2 = 0; smooth.fill(0); return; }   // silence: just the grid
    for (i = 0; i < N; i++) { re[i] = buf[off + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (i = 0; i < N / 2; i++) {
      var db = 10 * Math.log10(re[i] * re[i] + im[i] * im[i] + 1e-12);
      mag[i] = db;
      // fast attack, slower release so the display is calm but responsive
      smooth[i] = (smooth[i] && db < smooth[i]) ? smooth[i] * 0.75 + db * 0.25 : db;
    }
    var pk = -1e9; for (i = 2; i < N / 2; i++) if (smooth[i] > pk) pk = smooth[i];
    spec.ref = spec.ref == null ? pk : Math.max(pk, spec.ref - 0.25);   // slow auto-range
    var dbTop = spec.ref + 4, dbRange = 72;
    function yOf(db) { return top + ph * Math.min(1, Math.max(0, (dbTop - db) / dbRange)); }
    // filled spectrum
    var grad = ctx.createLinearGradient(0, top, 0, bot);
    grad.addColorStop(0, 'rgba(63,224,255,0.35)'); grad.addColorStop(1, 'rgba(63,224,255,0.02)');
    ctx.beginPath(); ctx.moveTo(0, bot);
    var binHz = rate / N, lastX = -1;
    for (i = 1; i < N / 2; i++) {
      var fr = i * binHz; if (fr < FMIN) continue; if (fr > FMAX) break;
      var x = xOf(fr, w);
      if (x - lastX < 0.75) continue;
      lastX = x;
      ctx.lineTo(x, yOf(smooth[i]));
    }
    ctx.lineTo(w, bot); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = 'rgba(63,224,255,0.7)'; ctx.lineWidth = 1; ctx.stroke();

    // LPC envelope + formant markers (only when there is real signal)
    if (level > 0.003) {
      var L = spec.lpc(buf.subarray ? buf.subarray(off) : buf.slice(off), rate);
      if (L) {
        var norm = -1e9; for (i = 0; i < L.env.length; i++) if (L.env[i] > norm) norm = L.env[i];
        var specPeak = -1e9; for (i = 2; i < N / 2; i++) if (mag[i] > specPeak) specPeak = mag[i];
        ctx.beginPath();
        var started = false;
        for (i = 0; i < L.env.length; i++) {
          if (L.freqs[i] < FMIN) continue;
          var ex = xOf(L.freqs[i], w), ey = yOf(L.env[i] - norm + specPeak - 2);
          if (!started) { ctx.moveTo(ex, ey); started = true; } else ctx.lineTo(ex, ey);
        }
        ctx.strokeStyle = 'rgba(255,179,71,0.85)'; ctx.lineWidth = 1.25; ctx.stroke();
        var k = 0.3;
        fmt.f1 = fmt.f1 ? fmt.f1 + (L.f1 - fmt.f1) * k : L.f1;
        fmt.f2 = fmt.f2 ? fmt.f2 + (L.f2 - fmt.f2) * k : L.f2;
        spec.formants = { f1: L.f1, f2: L.f2 };
      }
    } else { fmt.f1 *= 0.9; fmt.f2 *= 0.9; }
    [['F1', fmt.f1], ['F2', fmt.f2]].forEach(function (p) {
      if (!(p[1] > FMIN)) return;
      var x = Math.round(xOf(p[1], w)) + 0.5;
      ctx.strokeStyle = 'rgba(255,179,71,0.7)'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bot); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#ffb347'; ctx.font = '600 9.5px ui-monospace, Menlo, Consolas, monospace';
      var label = p[0] + ' ' + Math.round(p[1]);
      var tw = ctx.measureText(label).width;
      ctx.fillText(label, Math.min(w - tw - 3, x + 3), top + (p[0] === 'F1' ? 2 : 13) + 8);
    });
  };

  // ---------------- pitch readout ----------------
  var ro = ui.readout = {};
  var shown = { hz: 0 };
  ro.init = function () {
    ro.note = document.getElementById('roNote');
    ro.cents = document.getElementById('roCents');
    ro.hz = document.getElementById('roHz');
    ro.target = document.getElementById('roTarget');
    ro.bar = document.getElementById('roBar');
  };
  ro.update = function (m, targetNote) {
    if (!ro.note) return;
    var hz = m && m.f0 > 30 && m.rms > 0.002 ? m.f0 : 0;
    shown.hz = hz ? (shown.hz ? shown.hz + (hz - shown.hz) * 0.35 : hz) : 0;
    var txt, cents = '', hzTxt = '-- Hz', barPos = 50, barOn = false;
    var tMidi = targetNote ? ui.noteToMidi(targetNote) : null;
    if (shown.hz) {
      var mid = ui.hzToMidi(shown.hz), near = Math.round(mid), c = Math.round((mid - near) * 100);
      txt = ui.midiToNote(near);
      cents = (c >= 0 ? '+' : '') + c + '\u00a2';
      hzTxt = shown.hz.toFixed(1) + ' Hz';
      // the bar shows cents away from the word's target when it is close, else from the nearest note
      var ref = tMidi != null && Math.abs(mid - tMidi) < 1.5 ? (mid - tMidi) * 100 : c;
      barPos = 50 + Math.max(-50, Math.min(50, ref));
      barOn = true;
    } else { txt = '--'; }
    set(ro.note, 'text', txt);
    set(ro.cents, 'text', cents);
    set(ro.hz, 'text', hzTxt);
    set(ro.target, 'text', targetNote ? 'target ' + targetNote : '');
    var left = barPos.toFixed(1) + '%';
    if (ro.bar.style.left !== left) ro.bar.style.left = left;
    ro.bar.classList.toggle('off', !barOn);
  };
  function set(el, k, v) { if (el && el._v !== v) { el._v = v; el.textContent = v; } }
})();
