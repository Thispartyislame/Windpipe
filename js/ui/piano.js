// Windpipe piano strip: lights the sounding word's note (amber), the selected word's note (cyan) and the
// live pitch (a thin marker). Clicking a key sets the selected word's note.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};
  var piano = ui.piano = { lo: 36, hi: 84 };   // C2..C6 by default; widened to fit the song

  piano.init = function (cv, onPick) {
    piano.canvas = cv;
    piano.onPick = onPick;
    function pick(x, y) {
      var r = cv.getBoundingClientRect();
      var m = piano.hit(x - r.left, y - r.top, r.width, r.height);
      if (m != null) m = ui.clamp(m, ui.noteMin(), ui.noteMax());
      if (m != null && piano.onPick) { piano.flash = { midi: m, t: performance.now() }; piano.onPick(m); }
    }
    // Mouse/pen: pick on press. Touch: pick only on a tap (released quickly without moving), so scrolling
    // the strip or the page with a finger never retunes the selected word.
    var tap = null;
    piano.TAP_SLOP = 8; piano.TAP_MS = 600;
    cv.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'touch') { tap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() }; return; }
      pick(e.clientX, e.clientY);
      e.preventDefault();
    });
    cv.addEventListener('pointerup', function (e) {
      if (!tap || tap.id !== e.pointerId) return;
      var ok = Math.abs(e.clientX - tap.x) <= piano.TAP_SLOP && Math.abs(e.clientY - tap.y) <= piano.TAP_SLOP &&
        performance.now() - tap.t <= piano.TAP_MS;
      tap = null;
      if (ok) pick(e.clientX, e.clientY);
    });
    cv.addEventListener('pointercancel', function () { tap = null; }); // the browser took it for a scroll
    cv.addEventListener('pointermove', function (e) {
      if (tap && tap.id === e.pointerId && (Math.abs(e.clientX - tap.x) > piano.TAP_SLOP || Math.abs(e.clientY - tap.y) > piano.TAP_SLOP)) tap = null;
      var r = cv.getBoundingClientRect();
      var m = piano.hit(e.clientX - r.left, e.clientY - r.top, r.width, r.height);
      if (m !== piano.hover) { piano.hover = m; cv.title = m != null ? ui.midiToNote(m) : ''; }
    });
    cv.addEventListener('pointerleave', function () { piano.hover = null; });
  };

  // When the strip is wider than its box (phone layout: it scrolls sideways), bring a key into view.
  piano.reveal = function (midi) {
    var cv = piano.canvas, wrap = cv && cv.parentNode;
    if (midi == null || !wrap || wrap.scrollWidth <= wrap.clientWidth + 1) return;
    var r = cv.getBoundingClientRect(), k = piano.keyRect(midi, r.width, r.height);
    if (!k) return;
    var x = k.x + k.w / 2, sl = wrap.scrollLeft, w = wrap.clientWidth;
    if (x < sl + 30 || x > sl + w - 30) wrap.scrollLeft = Math.max(0, x - w / 2);
  };

  // Fit the range to the song: whole octaves C..C, at least 4 octaves, always covering every note.
  piano.fitSong = function (song) {
    var lo = 36, hi = 84;
    if (song && song.words) song.words.forEach(function (w) {
      var m = ui.noteToMidi(w.note);
      if (m != null) { lo = Math.min(lo, m); hi = Math.max(hi, m); }
    });
    lo = Math.floor(lo / 12) * 12; hi = Math.ceil(hi / 12) * 12;
    if (hi - lo < 48) hi = lo + 48;
    // never show keys outside the singable range (WP.NOTE_MIN..NOTE_MAX), so every key click is a valid note
    piano.lo = Math.max(lo, ui.noteMin()); piano.hi = Math.min(hi, ui.noteMax());
  };

  function whiteCount(lo, hi) { var c = 0; for (var m = lo; m <= hi; m++) if (!ui.isBlack(m)) c++; return c; }
  function layout(w, h) {
    var nW = whiteCount(piano.lo, piano.hi), ww = w / nW, keys = [], x = 0;
    for (var m = piano.lo; m <= piano.hi; m++) {
      if (!ui.isBlack(m)) { keys.push({ m: m, x: x, w: ww, black: false }); x += ww; }
    }
    for (m = piano.lo; m <= piano.hi; m++) {
      if (ui.isBlack(m)) {
        var prevWhite = null;
        for (var i = 0; i < keys.length; i++) if (keys[i].m === m - 1) prevWhite = keys[i];
        if (prevWhite) keys.push({ m: m, x: prevWhite.x + ww * 0.68, w: ww * 0.62, black: true });
      }
    }
    return { keys: keys, ww: ww, bh: h * 0.6 };
  }
  piano.keyRect = function (midi, w, h) {
    var L = layout(w, h);
    for (var i = 0; i < L.keys.length; i++) if (L.keys[i].m === midi) return L.keys[i];
    return null;
  };
  piano.hit = function (x, y, w, h) {
    var L = layout(w, h), i, k;
    if (y < L.bh) for (i = 0; i < L.keys.length; i++) { k = L.keys[i]; if (k.black && x >= k.x && x < k.x + k.w) return k.m; }
    for (i = 0; i < L.keys.length; i++) { k = L.keys[i]; if (!k.black && x >= k.x && x < k.x + k.w) return k.m; }
    return null;
  };

  // state: {sounding: midi|null, selected: midi|null, live: fractional midi|null}
  piano.draw = function (state) {
    if (!piano.canvas) return;
    var f = ui.fitCanvas(piano.canvas);
    piano.render(f.ctx, f.w, f.h, state || {});
  };
  piano.render = function (ctx, w, h, st) {
    var L = layout(w, h), i, k;
    var now = performance.now();
    var flash = piano.flash && now - piano.flash.t < 250 ? piano.flash.midi : null;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#05070a'; ctx.fillRect(0, 0, w, h);
    ctx.font = '600 9px ui-monospace, Menlo, Consolas, monospace'; ctx.textAlign = 'center';
    for (i = 0; i < L.keys.length; i++) {
      k = L.keys[i]; if (k.black) continue;
      var x0 = Math.round(k.x) + 0.5, x1 = Math.round(k.x + k.w) - 0.5;
      var g = ctx.createLinearGradient(0, 0, 0, h);
      if (k.m === st.sounding) { g.addColorStop(0, '#ffcf87'); g.addColorStop(1, '#ff9a2e'); }
      else if (k.m === st.selected || k.m === flash) { g.addColorStop(0, '#bff3ff'); g.addColorStop(1, '#5fd6f0'); }
      else if (k.m === piano.hover) { g.addColorStop(0, '#e6edf3'); g.addColorStop(1, '#b6c2cf'); }
      else { g.addColorStop(0, '#c9d2dc'); g.addColorStop(1, '#9aa6b3'); }
      ctx.fillStyle = g; ctx.fillRect(x0, 0, x1 - x0, h - 0.5);
      ctx.strokeStyle = '#0b0f14'; ctx.lineWidth = 1; ctx.strokeRect(x0, 0, x1 - x0, h - 0.5);
      if (k.m % 12 === 0) {
        ctx.fillStyle = k.m === st.sounding ? '#4a2600' : 'rgba(20,30,40,0.75)';
        ctx.fillText('C' + (k.m / 12 - 1), (x0 + x1) / 2, h - 5);
      }
    }
    // glow on the sounding key
    if (st.sounding != null) {
      var sk = null; for (i = 0; i < L.keys.length; i++) if (L.keys[i].m === st.sounding) sk = L.keys[i];
      if (sk && !sk.black) {
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        var rg = ctx.createRadialGradient(sk.x + sk.w / 2, 0, 0, sk.x + sk.w / 2, 0, sk.w * 2.2);
        rg.addColorStop(0, 'rgba(255,179,71,0.35)'); rg.addColorStop(1, 'rgba(255,179,71,0)');
        ctx.fillStyle = rg; ctx.fillRect(sk.x - sk.w * 2, 0, sk.w * 5, h);
        ctx.restore();
      }
    }
    for (i = 0; i < L.keys.length; i++) {
      k = L.keys[i]; if (!k.black) continue;
      var bx = Math.round(k.x) + 0.5, bw = Math.round(k.w);
      var bg = ctx.createLinearGradient(0, 0, 0, L.bh);
      if (k.m === st.sounding) { bg.addColorStop(0, '#ffb347'); bg.addColorStop(1, '#c66a10'); }
      else if (k.m === st.selected || k.m === flash) { bg.addColorStop(0, '#3fe0ff'); bg.addColorStop(1, '#127a92'); }
      else if (k.m === piano.hover) { bg.addColorStop(0, '#3a4654'); bg.addColorStop(1, '#1b232d'); }
      else { bg.addColorStop(0, '#1d242d'); bg.addColorStop(1, '#0a0d11'); }
      ctx.fillStyle = bg; ctx.fillRect(bx, 0, bw, L.bh);
      ctx.strokeStyle = '#000'; ctx.strokeRect(bx, 0, bw, L.bh);
    }
    // live pitch marker (fractional)
    if (st.live != null && st.live >= piano.lo - 0.5 && st.live <= piano.hi + 0.5) {
      var base = Math.floor(st.live + 0.5), frac = st.live - base;
      var kr = null; for (i = 0; i < L.keys.length; i++) if (L.keys[i].m === base) kr = L.keys[i];
      if (kr) {
        var lx = kr.x + kr.w / 2 + frac * L.ww * 0.58;
        ctx.fillStyle = '#3fe0ff'; ctx.shadowColor = '#3fe0ff'; ctx.shadowBlur = 6;
        ctx.fillRect(Math.round(lx) - 1, 0, 2, 4);
        ctx.shadowBlur = 0;
      }
    }
    ctx.textAlign = 'start';
  };
})();
