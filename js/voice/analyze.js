/* Windpipe analysis helpers (dev-voice): pitch, level, formants, WAV export. Used by tests, debug renders and
 * Export WAV. Not used in the audio thread. All per-frame results use a 10 ms hop; frame i is centred near
 * i * 10 ms.
 *
 *   WP.analyze.f0(samples, rate)            -> Array of Hz per 10 ms frame (0 = unvoiced/silent), YIN
 *   WP.analyze.pitch(samples, rate, t0, t1) -> median f0 (Hz) of the voiced frames between t0..t1 seconds
 *   WP.analyze.rms(samples, rate)           -> Array of RMS per 10 ms frame (20 ms window)
 *   WP.analyze.formants(samples, rate)      -> Array per 10 ms frame of [F1, F2, F3] Hz ([] if silent), LPC
 *   WP.analyze.formantsAt(samples, rate, t0, t1) -> median [F1, F2, F3] over the range
 *   WP.analyze.bandEnergy(samples, rate, lo, hi, t0, t1) -> fraction of energy between lo..hi Hz in t0..t1
 *   WP.analyze.maxJump(samples, i0, i1)     -> largest |x[n] - x[n-1]| in sample range
 *   WP.analyze.cents(hz, refHz)             -> 1200 * log2(hz / refHz)
 *   WP.analyze.toWav(samples, rate)         -> Uint8Array, 16-bit PCM mono RIFF/WAVE
 */
(function () {
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var WP = root.WP = root.WP || {};
  var HOP_S = 0.01;

  function frames(samples, rate) { return Math.max(0, Math.floor(samples.length / (rate * HOP_S))); }

  function rms(samples, rate) {
    var hop = Math.round(rate * HOP_S), win = hop * 2, nf = frames(samples, rate), out = new Array(nf);
    for (var f = 0; f < nf; f++) {
      var c = f * hop + (hop >> 1), a = Math.max(0, c - (win >> 1)), b = Math.min(samples.length, a + win), s = 0;
      for (var i = a; i < b; i++) s += samples[i] * samples[i];
      out[f] = b > a ? Math.sqrt(s / (b - a)) : 0;
    }
    return out;
  }

  // YIN on a 40 ms window (enough for two periods down to 50 Hz). Downsamples to <= 16 kHz first for speed.
  function f0(samples, rate, opts) {
    opts = opts || {};
    var fmin = opts.fmin || 60, fmax = opts.fmax || 1200, thr = opts.threshold || 0.15;
    var dec = Math.max(1, Math.floor(rate / 16000)), x = samples, r = rate;
    if (dec > 1) { x = lowpassDecimate(samples, dec); r = rate / dec; }
    var hop = r * HOP_S, W = Math.round(r * 0.025), tmax = Math.min(Math.ceil(r / fmin), W), tmin = Math.floor(r / fmax);
    var nf = frames(samples, rate), out = new Array(nf), d = new Float64Array(tmax + 2);
    var lv = rms(samples, rate), peak = 0;
    for (var p = 0; p < lv.length; p++) if (lv[p] > peak) peak = lv[p];
    for (var f = 0; f < nf; f++) {
      var start = Math.round(f * hop + hop / 2 - (W + tmax) / 2);
      if (start < 0) start = 0;
      if (start + W + tmax + 1 >= x.length || lv[f] < peak * 0.03 || lv[f] < 1e-4) { out[f] = 0; continue; }
      var tau, i;
      d[0] = 1;
      var run = 0, best = -1;
      for (tau = 1; tau <= tmax; tau++) {
        var s = 0;
        for (i = 0; i < W; i++) { var df = x[start + i] - x[start + i + tau]; s += df * df; }
        run += s;
        d[tau] = run > 0 ? s * tau / run : 1;
      }
      for (tau = Math.max(2, tmin); tau < tmax; tau++) {
        if (d[tau] < thr) { while (tau + 1 < tmax && d[tau + 1] < d[tau]) tau++; best = tau; break; }
      }
      if (best < 0) {   // no dip under threshold: take global min if it is reasonably periodic
        var mv = 1e9;
        for (tau = Math.max(2, tmin); tau < tmax; tau++) if (d[tau] < mv) { mv = d[tau]; best = tau; }
        if (mv > 0.35) { out[f] = 0; continue; }
      }
      var a = d[best - 1], b = d[best], c = d[best + 1], den = a - 2 * b + c;
      var off = den !== 0 ? 0.5 * (a - c) / den : 0;
      if (off > 1 || off < -1) off = 0;
      out[f] = r / (best + off);
    }
    return out;
  }

  function median(arr) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
  }

  function pitch(samples, rate, t0, t1) {
    var fr = f0(samples, rate), a = Math.floor((t0 || 0) / HOP_S), b = t1 == null ? fr.length : Math.ceil(t1 / HOP_S);
    var v = [];
    for (var i = Math.max(0, a); i < Math.min(fr.length, b); i++) if (fr[i] > 0) v.push(fr[i]);
    return median(v);
  }

  function lowpassDecimate(x, dec) {
    // windowed-sinc FIR (cutoff 0.45 of the new Nyquist... * 0.9) then keep every dec-th sample
    var taps = 16 * dec + 1, h = new Float64Array(taps), fc = 0.45 / dec, m = (taps - 1) / 2, sum = 0, i, k;
    for (i = 0; i < taps; i++) {
      var t = i - m, sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
      var w = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1));
      h[i] = sinc * w; sum += h[i];
    }
    for (i = 0; i < taps; i++) h[i] /= sum;
    var n = Math.floor(x.length / dec), y = new Float64Array(n);
    for (var o = 0; o < n; o++) {
      var c = o * dec, s = 0;
      for (k = 0; k < taps; k++) { var idx = c + k - m; if (idx >= 0 && idx < x.length) s += h[k] * x[idx]; }
      y[o] = s;
    }
    return y;
  }

  // LPC (autocorrelation + Levinson-Durbin) -> polynomial roots (Durand-Kerner) -> formants
  function lpc(x, order) {
    var n = x.length, r = new Float64Array(order + 1), i, k;
    for (k = 0; k <= order; k++) { var s = 0; for (i = k; i < n; i++) s += x[i] * x[i - k]; r[k] = s; }
    if (r[0] <= 0) return null;
    r[0] *= 1 + 1e-9;
    var a = new Float64Array(order + 1), tmp = new Float64Array(order + 1), e = r[0];
    a[0] = 1;
    for (i = 1; i <= order; i++) {
      var acc = r[i];
      for (k = 1; k < i; k++) acc += a[k] * r[i - k];
      var kk = -acc / e;
      tmp.set(a);
      for (k = 1; k < i; k++) a[k] = tmp[k] + kk * tmp[i - k];
      a[i] = kk;
      e *= 1 - kk * kk;
      if (e <= 0) return null;
    }
    return a;
  }

  function roots(a) {   // roots of z^p + a1 z^(p-1) + ... + ap
    var p = a.length - 1, re = new Float64Array(p), im = new Float64Array(p), i, j, it;
    for (i = 0; i < p; i++) { var ang = 2 * Math.PI * i / p + 0.4; re[i] = 0.9 * Math.cos(ang); im[i] = 0.9 * Math.sin(ang); }
    for (it = 0; it < 500; it++) {
      var moved = 0;
      for (i = 0; i < p; i++) {
        // evaluate polynomial at z_i (Horner)
        var pr = 1, pi = 0, zr = re[i], zi = im[i];
        for (j = 1; j <= p; j++) { var nr = pr * zr - pi * zi + a[j], ni = pr * zi + pi * zr; pr = nr; pi = ni; }
        var dr = 1, di = 0;
        for (j = 0; j < p; j++) {
          if (j === i) continue;
          var xr = zr - re[j], xi = zi - im[j], tr = dr * xr - di * xi, ti = dr * xi + di * xr; dr = tr; di = ti;
        }
        var dd = dr * dr + di * di; if (dd < 1e-300) continue;
        var qr = (pr * dr + pi * di) / dd, qi = (pi * dr - pr * di) / dd;
        re[i] -= qr; im[i] -= qi;
        moved += Math.abs(qr) + Math.abs(qi);
      }
      if (moved < 1e-12) break;
    }
    return { re: re, im: im };
  }

  function formantsOf(seg, r, order) {
    var n = seg.length, x = new Float64Array(n), i;
    for (i = 0; i < n; i++) {   // pre-emphasis + Hamming
      var v = seg[i] - (i ? 0.7 * seg[i - 1] : 0);
      x[i] = v * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (n - 1)));
    }
    var a = lpc(x, order); if (!a) return [];
    var rt = roots(a), list = [];
    for (i = 0; i < rt.re.length; i++) {
      if (rt.im[i] <= 0) continue;
      var f = Math.atan2(rt.im[i], rt.re[i]) * r / (2 * Math.PI);
      var mag = Math.sqrt(rt.re[i] * rt.re[i] + rt.im[i] * rt.im[i]);
      var bw = -Math.log(mag) * r / Math.PI;
      if (f > 150 && f < r / 2 - 200 && bw < 500) list.push(f);
    }
    list.sort(function (p, q) { return p - q; });
    return list.slice(0, 3);
  }

  function formants(samples, rate, opts) {
    opts = opts || {};
    var dec = Math.max(1, Math.round(rate / 11025)), x = dec > 1 ? lowpassDecimate(samples, dec) : samples, r = rate / dec;
    var hop = r * HOP_S, W = Math.round(r * 0.03), nf = frames(samples, rate), out = new Array(nf);
    var lv = rms(samples, rate), peak = 0, order = opts.order || 14;
    for (var p = 0; p < lv.length; p++) if (lv[p] > peak) peak = lv[p];
    for (var f = 0; f < nf; f++) {
      var start = Math.round(f * hop + hop / 2 - W / 2);
      if (start < 0 || start + W > x.length || lv[f] < peak * 0.05) { out[f] = []; continue; }
      out[f] = formantsOf(x.subarray ? x.subarray(start, start + W) : x.slice(start, start + W), r, order);
    }
    return out;
  }

  function formantsAt(samples, rate, t0, t1, opts) {
    var a = Math.max(0, Math.floor(t0 * rate)), b = Math.min(samples.length, Math.floor(t1 * rate));
    var fr = formants(samples.subarray ? samples.subarray(a, b) : samples.slice(a, b), rate, opts);
    var res = [];
    for (var k = 0; k < 3; k++) {
      var v = [];
      for (var i = 0; i < fr.length; i++) if (fr[i].length > k) v.push(fr[i][k]);
      res.push(Math.round(median(v)));
    }
    return res;
  }

  function bandEnergy(samples, rate, lo, hi, t0, t1) {
    // DFT magnitude via a radix-2 FFT over Hann frames
    var a = Math.max(0, Math.floor((t0 || 0) * rate)), b = Math.min(samples.length, t1 == null ? samples.length : Math.floor(t1 * rate));
    var N = 2048, re = new Float64Array(N), im = new Float64Array(N), tot = 0, band = 0;
    for (var s = a; s + N <= b; s += N >> 1) {
      for (var i = 0; i < N; i++) { re[i] = samples[s + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1))); im[i] = 0; }
      fft(re, im);
      for (var k = 1; k < N / 2; k++) {
        var e = re[k] * re[k] + im[k] * im[k], fq = k * rate / N;
        tot += e; if (fq >= lo && fq < hi) band += e;
      }
    }
    return tot > 0 ? band / tot : 0;
  }

  function fft(re, im) {
    var n = re.length, i, j = 0, k;
    for (i = 1; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { var t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (i = 0; i < n; i += len) {
        var cr = 1, ci = 0;
        for (k = 0; k < len / 2; k++) {
          var ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
          re[i + k + len / 2] = re[i + k] - ar; im[i + k + len / 2] = im[i + k] - ai;
          re[i + k] += ar; im[i + k] += ai;
          var nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }

  function maxJump(samples, i0, i1) {
    i0 = Math.max(1, i0 || 1); i1 = Math.min(samples.length, i1 == null ? samples.length : i1);
    var m = 0;
    for (var i = i0; i < i1; i++) { var d = Math.abs(samples[i] - samples[i - 1]); if (d > m) m = d; }
    return m;
  }

  function cents(hz, ref) { return 1200 * Math.log(hz / ref) / Math.LN2; }

  function toWav(samples, rate) {
    var n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), p = 0;
    function str(s) { for (var i = 0; i < s.length; i++) v.setUint8(p++, s.charCodeAt(i)); }
    str('RIFF'); v.setUint32(p, 36 + n * 2, true); p += 4; str('WAVE');
    str('fmt '); v.setUint32(p, 16, true); p += 4; v.setUint16(p, 1, true); p += 2; v.setUint16(p, 1, true); p += 2;
    v.setUint32(p, rate, true); p += 4; v.setUint32(p, rate * 2, true); p += 4; v.setUint16(p, 2, true); p += 2;
    v.setUint16(p, 16, true); p += 2;
    str('data'); v.setUint32(p, n * 2, true); p += 4;
    for (var i = 0; i < n; i++) {
      var s = samples[i]; if (!(s === s)) s = 0; s = s < -1 ? -1 : (s > 1 ? 1 : s);
      v.setInt16(p, Math.round(s * 32767), true); p += 2;
    }
    return new Uint8Array(buf);
  }

  WP.analyze = {
    f0: f0, pitch: pitch, rms: rms, formants: formants, formantsAt: formantsAt, bandEnergy: bandEnergy,
    maxJump: maxJump, cents: cents, toWav: toWav, median: median, HOP: HOP_S
  };
})();
