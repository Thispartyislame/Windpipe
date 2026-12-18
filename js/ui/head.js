// Windpipe head view: a side-view (sagittal) wireframe head with the vocal tract drawn live from the
// voice's meter (tract diameters glottis->lips, velum, rms, articulator controls).
//
// World space is roughly millimetres, x to the right (the face looks right), y down. The airway's fixed
// "outer" wall runs up the back of the pharynx, round the bend under the velum and forward along the
// palate to the lips; the moving "inner" wall (tongue root, tongue surface, lower lip) is the outer wall
// pushed inward by each segment's diameter. So the tongue drawn is the tongue the DSP is actually using.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};
  var head = ui.head = {};

  var CYAN = '63,224,255';
  var AMBER = '255,179,71';
  head.DIAM_SCALE = 10;     // world units (mm) per diameter unit (cm-ish, Pink-Trombone-like scale)
  head.DIAM_MAX = 3.4;      // clamp for drawing
  var VIEW = { x0: -74, x1: 124, y0: -70, y1: 128 };

  // ---------- geometry helpers ----------
  function catmull(pts, steps) {
    // Dense polyline through pts (Catmull-Rom).
    var out = [];
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || pts[i + 1];
      for (var k = 0; k < steps; k++) {
        var t = k / steps, t2 = t * t, t3 = t2 * t;
        out.push([
          0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
          0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
        ]);
      }
    }
    out.push(pts[pts.length - 1].slice());
    return out;
  }
  function rot(p, c, a) {
    var s = Math.sin(a), co = Math.cos(a), dx = p[0] - c[0], dy = p[1] - c[1];
    return [c[0] + dx * co - dy * s, c[1] + dx * s + dy * co];
  }
  function pathPoly(ctx, pts, close) {
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (close) ctx.closePath();
  }
  function smoothPath(ctx, pts, close) { pathPoly(ctx, catmull(pts, 8), close); }

  // ---------- the outer (fixed) airway wall ----------
  var OUTER = (function () {
    var pts = [];
    for (var y = 104; y > 36; y -= 2) pts.push([-2, y]);
    for (var k = 0; k <= 20; k++) { var u = k / 20 * Math.PI / 2; pts.push([24 - 26 * Math.cos(u), 36 - 26 * Math.sin(u)]); }
    var pal = catmull([[24, 10], [45, 6.5], [66, 7.5], [80, 11.5], [87, 18], [97, 23]], 10);
    for (var j = 1; j < pal.length; j++) pts.push(pal[j]);
    var cum = [0];
    for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts: pts, cum: cum, len: cum[cum.length - 1] };
  })();
  head.TRACT_LEN = OUTER.len;
  function outerAt(s) {
    var c = OUTER.cum, p = OUTER.pts, lo = 0, hi = c.length - 1;
    s = Math.max(0, Math.min(OUTER.len, s));
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (c[mid] <= s) lo = mid; else hi = mid; }
    var seg = c[hi] - c[lo] || 1, t = (s - c[lo]) / seg;
    var tx = (p[hi][0] - p[lo][0]) / seg, ty = (p[hi][1] - p[lo][1]) / seg;
    return { x: p[lo][0] + (p[hi][0] - p[lo][0]) * t, y: p[lo][1] + (p[hi][1] - p[lo][1]) * t, nx: -ty, ny: tx };
  }
  var frameCache = {};
  function frames(n) {
    if (frameCache[n]) return frameCache[n];
    var f = [];
    for (var i = 0; i < n; i++) f.push(outerAt(i / (n - 1) * OUTER.len));
    return (frameCache[n] = f);
  }

  // ---------- static anatomy (world coords) ----------
  var FACE_UPPER = [ // upper lip top -> nose -> forehead -> skull -> back of neck
    [98, 10], [103, 7], [112.5, 0], [108, -10], [99, -24], [93, -32], [96, -42], [93, -60],
    [86, -82], [68, -102], [36, -116], [0, -120], [-40, -112], [-72, -90], [-92, -56], [-96, -22], [-88, 8],
    [-74, 34], [-64, 58], [-60, 90], [-58, 128]];
  var THROAT = [[38, 77], [33, 85], [35, 96], [31, 104], [29, 116], [28, 128]];
  var JAW = [[95, 44], [98, 55], [95, 64], [86, 72], [66, 76], [48, 77], [38, 77]]; // chin -> under jaw
  var JAW_W = [1, 1, 1, 1, 0.75, 0.4, 0];                                         // how much each follows the jaw
  var MANDIBLE = [[-16, 6], [-20, 30], [-14, 54], [8, 62], [40, 66], [70, 64], [86, 58], [90, 46], [86, 38]];
  var PIVOT = [-22, -2];
  var CRANIUM_IN = [[80, -60], [74, -86], [56, -100], [24, -110], [-12, -110], [-46, -98], [-72, -74], [-84, -44], [-82, -16], [-60, -6], [-30, -10], [0, -16], [30, -22], [60, -34], [80, -60]];
  var NASAL = [[-2, 34], [-2, 6], [4, -6], [22, -12], [50, -14], [76, -12], [94, -6], [104, 3], [98, 6], [84, 2.5], [56, 1.5], [30, 2], [24, 4]];
  var PALATE_BONE = [[24, 4], [46, 2.5], [70, 3.5], [86, 6], [88, 12], [80, 9], [62, 5.5], [44, 5], [26, 8]];

  function drawStatic(ctx) {
    // Wireframe mesh clipped to the head silhouette.
    ctx.save();
    ctx.beginPath();
    smoothPath(ctx, FACE_UPPER.concat([[28, 128]]).concat(THROAT.slice().reverse()).concat(JAW.slice().reverse()), true);
    ctx.clip();
    ctx.lineWidth = 0.6 / head._scale;
    var y, x;
    for (y = -118; y < 130; y += 11) {
      ctx.beginPath();
      for (x = -100; x <= 120; x += 6) {
        var yy = y + 7 * Math.sin((x + 100) / 220 * Math.PI) - 0.0009 * (x - 10) * (x - 10) * 0.6;
        if (x === -100) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
      }
      ctx.strokeStyle = 'rgba(' + CYAN + ',0.075)'; ctx.stroke();
    }
    for (x = -96; x < 120; x += 13) {
      ctx.beginPath();
      for (y = -120; y <= 130; y += 6) {
        var xx = x + 9 * Math.sin((y + 120) / 250 * Math.PI) * (1 - Math.abs(x) / 160);
        if (y === -120) ctx.moveTo(xx, y); else ctx.lineTo(xx, y);
      }
      ctx.strokeStyle = 'rgba(' + CYAN + ',0.05)'; ctx.stroke();
    }
    ctx.restore();

    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    function glowStroke(build, alpha, width) {
      ctx.beginPath(); build();
      ctx.strokeStyle = 'rgba(' + CYAN + ',' + (alpha * 0.18) + ')'; ctx.lineWidth = width * 4 / head._scale; ctx.stroke();
      ctx.strokeStyle = 'rgba(' + CYAN + ',' + alpha + ')'; ctx.lineWidth = width / head._scale; ctx.stroke();
    }
    // Inner cranium, cervical spine, larynx, ear, eye: faint structure lines.
    glowStroke(function () { smoothPath(ctx, CRANIUM_IN, true); }, 0.16, 0.8);
    glowStroke(function () { smoothPath(ctx, [[-4, -30], [-20, -12], [-40, -2], [-56, 8], [-62, 26]], false); }, 0.12, 0.7);
    for (var v = 0; v < 7; v++) {
      var vy = 30 + v * 14;
      ctx.beginPath();
      roundRect(ctx, -30 + v * 0.3, vy, 17, 10.5, 3);
      ctx.strokeStyle = 'rgba(' + CYAN + ',0.18)'; ctx.lineWidth = 0.8 / head._scale; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-31, vy + 5); ctx.lineTo(-40, vy + 8); ctx.stroke();
    }
    glowStroke(function () { smoothPath(ctx, [[16, 88], [30, 92], [33, 104], [28, 116], [16, 114]], false); }, 0.2, 0.8);
    glowStroke(function () { // trachea below the glottis
      ctx.moveTo(-2, 106); ctx.lineTo(-3, 128); ctx.moveTo(13, 106); ctx.lineTo(15, 128);
    }, 0.22, 0.8);
    for (var r = 0; r < 4; r++) { ctx.beginPath(); ctx.ellipse(6, 112 + r * 5, 8.5, 1.4, 0, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(' + CYAN + ',0.12)'; ctx.lineWidth = 0.6 / head._scale; ctx.stroke(); }
    glowStroke(function () { ctx.ellipse(-30, -6, 9, 16, -0.15, 0, Math.PI * 2); }, 0.22, 0.8);
    glowStroke(function () { ctx.ellipse(-30, -5, 4, 8, -0.15, 0, Math.PI * 2); }, 0.12, 0.6);
    glowStroke(function () { smoothPath(ctx, [[62, -38], [70, -42], [80, -39], [71, -35], [62, -38]], false); }, 0.3, 0.8);
    glowStroke(function () { ctx.moveTo(60, -48); ctx.quadraticCurveTo(74, -54, 86, -48); }, 0.2, 0.8); // brow
    // Nasal cavity outline, turbinates, hard palate bone.
    glowStroke(function () { smoothPath(ctx, NASAL, false); }, 0.42, 0.9);
    for (var tb = 0; tb < 3; tb++) {
      glowStroke(function () {
        var y0 = -8 + tb * 4.5;
        ctx.moveTo(26 + tb * 6, y0); ctx.bezierCurveTo(46, y0 - 3, 70, y0 - 2, 82 - tb * 4, y0 + 2.5);
        ctx.bezierCurveTo(70, y0 + 3.5, 46, y0 + 3, 30 + tb * 6, y0 + 1.5);
      }, 0.16, 0.6);
    }
    glowStroke(function () { smoothPath(ctx, PALATE_BONE, true); }, 0.28, 0.8);
    // Upper incisor.
    glowStroke(function () { smoothPath(ctx, [[86, 9], [89.5, 13], [91.8, 21.2], [90, 21.6], [86.5, 15], [85, 10]], false); }, 0.55, 0.9);
    // Face profile and throat (the bright silhouette).
    glowStroke(function () { smoothPath(ctx, FACE_UPPER, false); }, 0.85, 1.2);
    glowStroke(function () { smoothPath(ctx, THROAT, false); }, 0.75, 1.1);
    // Labels
    ctx.font = (7 / 1) + 'px ' + 'ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = 'rgba(' + CYAN + ',0.32)';
    ctx.fillText('NASAL', 40, -17);
    ctx.fillText('LARYNX', 36, 114);
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }

  // ---------- fake meters (neutral shape, demo mode, tests) ----------
  var NEUTRAL = { tongueX: 0.5, tongueY: 0.5, lipOpen: 0.6, lipRound: 0.2, tipPlace: 0.5, tipClose: 0, backClose: 0, velum: 0, voice: 1, fric: 0, asp: 0 };
  head.NEUTRAL = NEUTRAL;
  head.SHAPES = {
    neutral: {},
    a: { tongueX: 0.15, tongueY: 1, lipOpen: 1, lipRound: 0.05 },
    i: { tongueX: 0.95, tongueY: 0, lipOpen: 0.45, lipRound: 0 },
    u: { tongueX: 0.25, tongueY: 0.05, lipOpen: 0.15, lipRound: 1 },
    s: { tongueX: 0.8, tongueY: 0.3, lipOpen: 0.4, tipPlace: 0.5, tipClose: 0.92, fric: 1, voice: 0 },
    m: { lipOpen: 0, velum: 1 },
    k: { tongueX: 0.3, backClose: 1, voice: 0 }
  };
  // Diameters (n segments, glottis->lips) for a control frame. Only for the UI's own neutral/demo
  // drawing; the real shape comes from the DSP's meter.
  head.diamFromCtrl = function (c, n) {
    n = n || 44;
    var ctrl = {}, k;
    for (k in NEUTRAL) ctrl[k] = NEUTRAL[k];
    for (k in c || {}) ctrl[k] = c[k];
    var d = new Float32Array(n), f = n / 44;
    var tc = (12 + 17 * ctrl.tongueX) * f;              // tongue body centre index
    var closeH = 1 - ctrl.tongueY;                       // 1 = high
    var dc = 2.9 - 2.55 * closeH;                        // diameter under the tongue body
    for (var i = 0; i < n; i++) {
      var g = i / f;
      var base = g < 5 ? 0.55 + g * 0.12 : g < 12 ? 1.15 + (g - 5) * 0.05 : 1.6;
      var dist = (i - tc) / (9 * f), w = Math.abs(dist) < 1 ? 0.5 + 0.5 * Math.cos(Math.PI * dist) : 0;
      var v = base + (dc - base) * w;
      // the far side of the tongue opens as the tongue moves away
      if (g > 7 && g < 38) v += (i < tc ? 1 - ctrl.tongueX : ctrl.tongueX) * 0.6 * (1 - w) * (0.4 + ctrl.tongueY);
      // velar closure (k/g) and tip closure (t/d/s/n)
      var vc = (16 + 6 * ctrl.tongueX) * f, vd = Math.abs(i - vc) / (2.5 * f);
      if (vd < 1) v = Math.min(v, v * (1 - ctrl.backClose * (1 - vd * vd)));
      var tp = (37 - 3 * ctrl.tipPlace) * f, td = Math.abs(i - tp) / (2.2 * f);
      if (td < 1) v = Math.min(v, v * (1 - ctrl.tipClose * (1 - td * td) * 0.97));
      if (g >= 39) { var lip = (g - 39) / 4; v = v * (1 - lip) + (0.02 + 2.2 * ctrl.lipOpen * (1 - 0.55 * ctrl.lipRound)) * lip; }
      d[i] = Math.max(0, v);
    }
    return d;
  };
  head.fakeMeter = function (shape, opts) {
    opts = opts || {};
    var c = typeof shape === 'string' ? (head.SHAPES[shape] || {}) : (shape || {});
    var ctrl = {}, k;
    for (k in NEUTRAL) ctrl[k] = NEUTRAL[k];
    for (k in c) ctrl[k] = c[k];
    var f0 = opts.f0 || 220, rate = 44100;
    var scope = new Float32Array(1024);
    var F = vowelFormants(ctrl), phase = opts.phase || 0;
    var noise = ctrl.fric > 0.3;
    var rng = (WP.makeRng ? WP.makeRng(7) : function () { return 0.5; });
    for (var i = 0; i < 1024; i++) {
      var t = i / rate, s = 0;
      if (!noise) {
        for (var h = 1; h * f0 < 5000; h++) {
          var fh = h * f0;
          var a = 1 / h * (reson(fh, F[0], 90) + 0.7 * reson(fh, F[1], 120) + 0.3 * reson(fh, F[2], 160));
          s += a * Math.sin(2 * Math.PI * fh * t + phase + h * 0.7);
        }
        s *= 0.5;
      } else {
        s = (rng() * 2 - 1) * 0.25;
      }
      scope[i] = s;
    }
    return {
      diam: (WP.dsp && WP.dsp.diameters) ? WP.dsp.diameters(ctrl) : head.diamFromCtrl(ctrl, 44), nose: new Float32Array(28), velum: ctrl.velum,
      f0: noise ? 0 : f0, rms: opts.rms != null ? opts.rms : 0.12, scope: scope, ctrl: ctrl, fake: true
    };
  };
  function reson(f, fc, bw) { var x = (f - fc) / bw; return 1 / (1 + x * x); }
  function vowelFormants(c) {
    var F1 = 250 + 600 * c.tongueY, F2 = 800 + 1500 * c.tongueX - 500 * c.lipRound;
    return [F1, F2, 2600];
  }

  // ---------- live state with smoothing ----------
  var disp = null, dispVel = 0, dispRms = 0, dispJaw = 0, dispRound = 0.2, dispFric = 0, dispVoice = 0, dispAsp = 0;
  var flowPhase = 0, lastT = 0;
  var cache = null; // offscreen static layer {cv, w, h, dpr}

  head.reset = function () { disp = null; };

  function computeLayout(w, h) {
    var vw = VIEW.x1 - VIEW.x0, vh = VIEW.y1 - VIEW.y0;
    var s = Math.min(h * 0.98 / vh, w * 0.62 / vw);
    // keep the head right of the HUD text when the panel is wide; centre it when narrow
    var cx = w > vw * s * 1.75 ? w * 0.6 : w * 0.5;
    var ox = cx - (VIEW.x0 + vw / 2) * s, oy = h / 2 - (VIEW.y0 + vh / 2) * s;
    return { s: s, ox: ox, oy: oy };
  }

  // Draw into a context of CSS size w x h (already scaled for DPR). meter may be null.
  head.render = function (ctx, w, h, meter, dpr, now) {
    now = now || performance.now();
    var dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 1 / 60;
    lastT = now;
    var L = computeLayout(w, h);
    head._scale = L.s;

    var m = meter || head._neutral || (head._neutral = head.fakeMeter('neutral', { rms: 0 }));
    var src = m.diam && m.diam.length ? m.diam : head._neutral.diam;
    var n = src.length;
    if (!disp || disp.length !== n) { disp = new Float32Array(n); for (var q = 0; q < n; q++) disp[q] = src[q]; }
    var a = 1 - Math.exp(-dt / 0.022);
    for (var i = 0; i < n; i++) {
      var tv = src[i]; if (!(tv >= 0)) tv = 0; if (tv > head.DIAM_MAX) tv = head.DIAM_MAX;
      disp[i] += (tv - disp[i]) * a;
    }
    var c = m.ctrl || NEUTRAL;
    var b = 1 - Math.exp(-dt / 0.04);
    var vel = m.velum != null ? m.velum : (c.velum || 0);
    dispVel += ((vel || 0) - dispVel) * b;
    var rmsT = m.rms > 0 ? Math.min(1, m.rms) : 0;
    dispRms += (rmsT - dispRms) * (rmsT > dispRms ? 1 - Math.exp(-dt / 0.015) : 1 - Math.exp(-dt / 0.12));
    dispRound += ((c.lipRound != null ? c.lipRound : 0.2) - dispRound) * b;
    dispFric += ((c.fric || 0) - dispFric) * b;
    dispAsp += ((c.asp || 0) - dispAsp) * b;
    dispVoice += ((c.voice != null ? c.voice : 1) - dispVoice) * b;
    // jaw follows how open the front of the mouth is
    var oral = 0, cnt = 0;
    for (i = Math.floor(n * 0.66); i < Math.floor(n * 0.88); i++) { oral += disp[i]; cnt++; }
    oral = cnt ? oral / cnt : 1.5;
    var lipD = 0; for (i = n - 3; i < n; i++) lipD += disp[i]; lipD /= 3;
    // jaw angle (radians): follows the lip gap and how open the front of the mouth is
    var jawT = Math.max(0, Math.min(0.17, 0.042 * lipD + 0.035 * Math.max(0, oral - 1)));
    dispJaw += (jawT - dispJaw) * b;
    flowPhase = (flowPhase + dt * (0.15 + dispRms * 6)) % 1;

    // static layer
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (!cache || cache.w !== pw || cache.h !== ph) {
      var cv = (cache && cache.cv) || document.createElement('canvas');
      cv.width = pw; cv.height = ph;
      var sc = cv.getContext('2d');
      sc.setTransform(dpr * L.s, 0, 0, dpr * L.s, dpr * L.ox, dpr * L.oy);
      drawStatic(sc);
      sc.setTransform(dpr, 0, 0, dpr, 0, 0);
      sc.globalCompositeOperation = 'destination-out';
      var yTop = L.oy + VIEW.y0 * L.s, fadeH = 46 * L.s;
      var fg = sc.createLinearGradient(0, yTop, 0, yTop + fadeH);
      fg.addColorStop(0, 'rgba(0,0,0,1)'); fg.addColorStop(1, 'rgba(0,0,0,0)');
      sc.fillStyle = fg; sc.fillRect(0, 0, w, yTop + fadeH);
      var yBot = L.oy + VIEW.y1 * L.s, fadeB = 22 * L.s;
      var fb = sc.createLinearGradient(0, yBot - fadeB, 0, yBot);
      fb.addColorStop(0, 'rgba(0,0,0,0)'); fb.addColorStop(1, 'rgba(0,0,0,1)');
      sc.fillStyle = fb; sc.fillRect(0, yBot - fadeB, w, h - (yBot - fadeB));
      sc.globalCompositeOperation = 'source-over';
      cache = { cv: cv, w: pw, h: ph };
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    ctx.drawImage(cache.cv, 0, 0);
    ctx.restore();

    ctx.save();
    ctx.translate(L.ox, L.oy); ctx.scale(L.s, L.s);
    drawDynamic(ctx, n, c);
    ctx.restore();
  };

  function drawDynamic(ctx, n, c) {
    var S = head._scale, K = head.DIAM_SCALE;
    var F = frames(n);
    var jawA = dispJaw;
    var prot = dispRound * 5;
    // walls
    var outer = [], inner = [], mid = [];
    var lipStart = Math.floor(n * 0.86);
    for (var i = 0; i < n; i++) {
      var f = F[i], d = disp[i] * K;
      var lw = i <= lipStart ? 0 : Math.min(1, (i - lipStart) / (n * 0.07));
      var off = -0.28 * lw * Math.max(0, d - 6);         // upper lip lifts a little, the lower lip (and jaw) do most
      var px = lw * prot;
      var ox = f.x + f.nx * off + px, oy = f.y + f.ny * off;
      var ix = ox + f.nx * d, iy = oy + f.ny * d;
      outer.push([ox, oy]); inner.push([ix, iy]); mid.push([(ox + ix) / 2, (oy + iy) / 2]);
    }
    var glow = Math.min(1, 0.12 + dispRms * 4.5);

    // --- nasal glow (velum open) ---
    if (dispVel > 0.02) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.beginPath(); smoothPath(ctx, NASAL, true);
      ctx.fillStyle = 'rgba(' + AMBER + ',' + (dispVel * (0.08 + glow * 0.4)) + ')';
      ctx.fill();
      ctx.lineWidth = 3 / S; ctx.strokeStyle = 'rgba(' + AMBER + ',' + (dispVel * glow * 0.35) + ')'; ctx.stroke();
      ctx.restore();
    }

    // --- tongue body (below the inner wall) ---
    var jawPts = JAW.map(function (p, k) { return rot(p, PIVOT, jawA * JAW_W[k]); });
    var t0 = Math.floor(n * 0.1), t1 = Math.floor(n * 0.86);
    var tongue = inner.slice(t0, t1 + 1);
    var floor = [[86, 40], [76, 54], [56, 62], [36, 66]].map(function (p, k) { return rot(p, PIVOT, jawA * (1 - k * 0.22)); });
    floor.push([24, 74], [18, 86], [inner[t0][0] + 2, inner[t0][1] + 4]);
    ctx.beginPath();
    pathPoly(ctx, tongue.concat(floor), true);
    var tg = ctx.createLinearGradient(0, 0, 0, 70);
    tg.addColorStop(0, 'rgba(18,60,80,0.55)'); tg.addColorStop(1, 'rgba(6,18,26,0.35)');
    ctx.fillStyle = tg; ctx.fill();
    // contour lines inside the tongue, parallel to its surface (wireframe depth)
    ctx.save(); ctx.clip();
    for (var cl = 1; cl <= 4; cl++) {
      ctx.beginPath();
      for (i = t0; i <= t1; i++) {
        var fr = F[i], o = cl * 4.2;
        var x = inner[i][0] + fr.nx * o, y = inner[i][1] + fr.ny * o;
        if (i === t0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(' + CYAN + ',' + (0.22 - cl * 0.04) + ')'; ctx.lineWidth = 0.7 / S; ctx.stroke();
    }
    ctx.restore();

    // --- airway glow ---
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.beginPath(); pathPoly(ctx, outer.concat(inner.slice().reverse()), true);
    var ag = ctx.createLinearGradient(0, 104, 90, 10);
    ag.addColorStop(0, 'rgba(255,140,40,' + (glow * 0.75) + ')');
    ag.addColorStop(0.5, 'rgba(' + AMBER + ',' + (glow * 0.6) + ')');
    ag.addColorStop(1, 'rgba(255,210,140,' + (glow * 0.5) + ')');
    ctx.fillStyle = ag; ctx.fill();
    // soft halo along the airway centre
    ctx.beginPath(); pathPoly(ctx, mid, false);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(' + AMBER + ',' + (glow * 0.09) + ')'; ctx.lineWidth = 12; ctx.stroke();
    ctx.strokeStyle = 'rgba(' + AMBER + ',' + (glow * 0.1) + ')'; ctx.lineWidth = 5; ctx.stroke();
    // turbulence hot spot at the tightest constriction
    if (dispFric > 0.03 || dispAsp > 0.03) {
      var mi = Math.floor(n * 0.2), md = 1e9;
      for (i = Math.floor(n * 0.2); i < n - 1; i++) if (disp[i] < md) { md = disp[i]; mi = i; }
      var hp = dispFric > dispAsp ? mid[mi] : mid[1];
      var amt = Math.max(dispFric, dispAsp) * (0.4 + glow);
      var rg = ctx.createRadialGradient(hp[0], hp[1], 0, hp[0], hp[1], 12);
      rg.addColorStop(0, 'rgba(255,240,210,' + Math.min(1, amt) + ')'); rg.addColorStop(1, 'rgba(255,170,60,0)');
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(hp[0], hp[1], 12, 0, Math.PI * 2); ctx.fill();
    }
    // air particles flowing glottis -> lips
    if (glow > 0.15) {
      for (var p = 0; p < 26; p++) {
        var u = (p / 26 + flowPhase) % 1, fi = u * (n - 1), i0 = Math.floor(fi), i1 = Math.min(n - 1, i0 + 1), tt = fi - i0;
        var px2 = mid[i0][0] + (mid[i1][0] - mid[i0][0]) * tt, py2 = mid[i0][1] + (mid[i1][1] - mid[i0][1]) * tt;
        var room = disp[i0] * K;
        ctx.fillStyle = 'rgba(255,230,180,' + (glow * 0.55 * Math.min(1, room / 3)) + ')';
        ctx.beginPath(); ctx.arc(px2, py2, 0.9, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();

    // --- velum flap (rotates down/forward when open) ---
    var anchor = [24, 9.5], va = -0.42 * dispVel;
    var flapTop = [], flapBot = [];
    for (var k2 = 0; k2 <= 10; k2++) {
      var uu = Math.PI / 2 - k2 / 10 * (Math.PI / 2 - 0.36);
      var bx = 24 - 26 * Math.cos(uu), by = 36 - 26 * Math.sin(uu);
      var th = 6.5 * (1 - k2 / 14);
      flapBot.push(rot([bx, by], anchor, va));
      flapTop.push(rot([bx - Math.cos(uu) * th, by - Math.sin(uu) * th], anchor, va));
    }
    ctx.beginPath(); smoothPath(ctx, flapBot.concat(flapTop.reverse()), true);
    ctx.fillStyle = 'rgba(14,40,54,0.85)'; ctx.fill();
    strokeGlow(ctx, 0.75, 1.0, S);

    // --- walls ---
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath(); pathPoly(ctx, outer, false); strokeGlow(ctx, 0.75, 1.1, S);
    ctx.beginPath(); pathPoly(ctx, inner, false); strokeGlow(ctx, 1, 1.5, S);   // tongue surface: brightest line
    // glottis: vocal folds that shimmer with voicing
    var g0 = F[0], gw = disp[0] * K, vib = dispVoice * dispRms > 0.01 ? Math.sin(performance.now() / 9) * Math.min(1.5, dispRms * 12) : 0;
    ctx.beginPath();
    ctx.moveTo(g0.x - 4, g0.y + 2); ctx.lineTo(g0.x + gw * 0.5 - 0.6 - vib * 0.4, g0.y);
    ctx.moveTo(g0.x + gw + 18, g0.y + 2); ctx.lineTo(g0.x + gw * 0.5 + 0.6 + vib * 0.4, g0.y);
    strokeGlow(ctx, 0.9, 1.4, S);

    // --- jaw, lower teeth, lips ---
    ctx.beginPath(); smoothPath(ctx, jawPts, false); strokeGlow(ctx, 0.85, 1.2, S);
    ctx.beginPath(); smoothPath(ctx, MANDIBLE.map(function (p) { return rot(p, PIVOT, jawA); }), false); strokeGlow(ctx, 0.2, 0.8, S);
    var lo = outer[n - 1], li = inner[n - 1];
    var pr = prot * 1.2;
    // lower incisor sits just behind the lower lip and moves with it
    var tip = [li[0] - 7, li[1] + 1.2];
    var lt = [[tip[0] - 3.5, tip[1] + 12], [tip[0] - 1.2, tip[1] + 4], tip, [tip[0] + 1.6, tip[1] + 0.8], [tip[0] + 0.6, tip[1] + 6], [tip[0] - 1.6, tip[1] + 12.5]];
    ctx.beginPath(); smoothPath(ctx, lt, false); strokeGlow(ctx, 0.5, 0.9, S);
    // lips: rounded fleshy profiles around the end of the airway
    var upper = [[98, 10], [102 + pr * 0.6, 14], [104.5 + pr, lo[1] - 3], [103.5 + pr, lo[1] - 0.2], [lo[0] + 2, lo[1] + 0.2], lo];
    var chinTop = jawPts[0];
    var lower = [li, [li[0] + 2, li[1] - 0.2], [104 + pr, li[1] + 0.6], [105 + pr * 0.9, li[1] + 5], [101 + pr * 0.5, li[1] + 10.5], chinTop];
    ctx.beginPath(); smoothPath(ctx, upper, false); strokeGlow(ctx, 0.95, 1.2, S);
    ctx.beginPath(); smoothPath(ctx, lower, false); strokeGlow(ctx, 0.95, 1.2, S);
  }

  function strokeGlow(ctx, alpha, width, S) {
    ctx.strokeStyle = 'rgba(' + CYAN + ',' + (alpha * 0.16) + ')'; ctx.lineWidth = width * 4.5 / S; ctx.stroke();
    ctx.strokeStyle = 'rgba(' + CYAN + ',' + alpha + ')'; ctx.lineWidth = width / S; ctx.stroke();
  }

  // ---------- canvas binding ----------
  head.init = function (canvas) { head.canvas = canvas; };
  head.draw = function (meter, now) {
    if (!head.canvas) return;
    var f = ui.fitCanvas(head.canvas);
    head.render(f.ctx, f.w, f.h, meter, f.dpr, now);
  };
})();
