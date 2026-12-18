// Windpipe knobs: round knobs with coloured value arcs bound to WP.settings.
// Drag up/down (Shift = fine), wheel, double-click resets, arrow keys/PageUp/PageDown/Home/End when focused.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};
  var knobs = ui.knobs = { list: [] };

  knobs.DEFS = [
    { key: 'tenseness', label: 'Tenseness', min: 0, max: 1, def: 0.6, color: '#ff8a3d', fmt: pct },
    { key: 'breath', label: 'Breath', min: 0, max: 1, def: 0.15, color: '#9ad7ff', fmt: pct },
    { key: 'tractSize', label: 'Tract size', min: 0.8, max: 1.2, def: 1.0, color: '#b48cff', fmt: function (v) { return '\u00d7' + v.toFixed(2); } },
    { key: 'vibRate', label: 'Vib rate', min: 3, max: 8, def: 5.5, color: '#ff6fae', fmt: function (v) { return v.toFixed(1) + ' Hz'; } },
    { key: 'vibDepth', label: 'Vib depth', min: 0, max: 100, def: 35, color: '#ff4fd8', fmt: function (v) { return Math.round(v) + ' \u00a2'; } },
    { key: 'glide', label: 'Glide', min: 0, max: 300, def: 60, color: '#6fff9e', fmt: function (v) { return Math.round(v) + ' ms'; } },
    { key: 'volume', label: 'Volume', min: 0, max: 1, def: 0.8, color: '#3fe0ff', fmt: pct },
    { key: 'room', label: 'Room', min: 0, max: 1, def: 0.15, color: '#3fffd0', fmt: pct }
  ];
  function pct(v) { return Math.round(v * 100) + '%'; }

  var tip;
  function showTip(k, on) {
    tip = tip || document.getElementById('knobTip');
    if (!tip) return;
    if (!on) { tip.hidden = true; return; }
    var r = k.cv.getBoundingClientRect();
    tip.textContent = k.def.label + ': ' + k.def.fmt(k.value);
    tip.style.left = (r.left + r.width / 2) + 'px';
    tip.style.top = (r.top - 6) + 'px';
    tip.hidden = false;
  }

  function getVal(d) {
    var v = WP.settings && WP.settings[d.key];
    return typeof v === 'number' && isFinite(v) ? v : d.def;
  }
  function setVal(k, v, fromUser) {
    var d = k.def;
    v = ui.clamp(v, d.min, d.max);
    // round to something sensible for the range
    var stepR = (d.max - d.min) / 1000;
    v = Math.round(v / stepR) * stepR;
    if (v === k.value && fromUser) return;
    k.value = v;
    k.el.setAttribute('aria-valuenow', String(+v.toFixed(4)));
    k.el.setAttribute('aria-valuetext', d.fmt(v));
    k.valEl.textContent = d.fmt(v);
    k.dirty = true;
    if (fromUser) {
      if (WP.setSetting) WP.setSetting(d.key, v);
      else { WP.settings = WP.settings || {}; WP.settings[d.key] = v; }
      if (k.tipOn) showTip(k, true);
    }
  }

  knobs.init = function (host) {
    host.innerHTML = '';
    knobs.list = [];
    knobs.DEFS.forEach(function (d) {
      var el = ui.el('div', 'knob');
      el.tabIndex = 0;
      el.setAttribute('role', 'slider');
      el.setAttribute('aria-label', d.label);
      el.setAttribute('aria-valuemin', String(d.min));
      el.setAttribute('aria-valuemax', String(d.max));
      el.dataset.key = d.key;
      var cv = ui.el('canvas');
      var lab = ui.el('div', 'k-label', d.label);
      var val = ui.el('div', 'k-val');
      el.appendChild(cv); el.appendChild(lab); el.appendChild(val);
      host.appendChild(el);
      var k = { def: d, el: el, cv: cv, valEl: val, value: NaN, dirty: true };
      knobs.list.push(k);
      setVal(k, getVal(d), false);
      bind(k);
    });
    if (WP.on) WP.on('settings', knobs.sync);
  };

  knobs.sync = function () {
    knobs.list.forEach(function (k) { var v = getVal(k.def); if (Math.abs(v - k.value) > 1e-9) setVal(k, v, false); });
  };

  function bind(k) {
    var d = k.def, range = d.max - d.min;
    var drag = null;
    k.el.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      k.el.focus();
      drag = { y: e.clientY, v: k.value, id: e.pointerId, shift: e.shiftKey };
      try { k.el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      k.tipOn = true; showTip(k, true);
      e.preventDefault();
    });
    k.el.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dy = drag.y - e.clientY;
      var perPx = range / (e.shiftKey ? 800 : 160);
      // re-anchor when Shift changes so the knob does not jump
      if (drag.shift !== e.shiftKey) { drag.y = e.clientY; drag.v = k.value; drag.shift = e.shiftKey; dy = 0; }
      setVal(k, drag.v + dy * perPx, true);
    });
    function end() { if (drag) { drag = null; k.tipOn = false; showTip(k, false); } }
    k.el.addEventListener('pointerup', end);
    k.el.addEventListener('pointercancel', end);
    k.el.addEventListener('lostpointercapture', end);
    k.el.addEventListener('dblclick', function () { setVal(k, d.def, true); k.tipOn = true; showTip(k, true); setTimeout(function () { k.tipOn = false; showTip(k, false); }, 700); });
    k.el.addEventListener('wheel', function (e) {
      e.preventDefault();
      var dir = e.deltaY < 0 ? 1 : -1;
      setVal(k, k.value + dir * range * (e.shiftKey ? 0.005 : 0.025), true);
      k.tipOn = true; showTip(k, true);
      clearTimeout(k._wt); k._wt = setTimeout(function () { k.tipOn = false; showTip(k, false); }, 700);
    }, { passive: false });
    k.el.addEventListener('mouseenter', function () { if (!drag) showTip(k, true); });
    k.el.addEventListener('mouseleave', function () { if (!drag) showTip(k, false); });
    k.el.addEventListener('focus', function () { if (k.el.matches(':focus-visible')) showTip(k, true); });
    k.el.addEventListener('blur', function () { showTip(k, false); });
    k.el.addEventListener('keydown', function (e) {
      var step = range * (e.shiftKey ? 0.005 : 0.02), v = null;
      switch (e.key) {
        case 'ArrowUp': case 'ArrowRight': v = k.value + step; break;
        case 'ArrowDown': case 'ArrowLeft': v = k.value - step; break;
        case 'PageUp': v = k.value + range * 0.1; break;
        case 'PageDown': v = k.value - range * 0.1; break;
        case 'Home': if (!e.ctrlKey) { v = d.min; } break;
        case 'End': v = d.max; break;
        case 'Delete': v = d.def; break;
      }
      if (v != null) {
        e.preventDefault(); e.stopPropagation();
        setVal(k, v, true); showTip(k, true);
      }
    });
  }

  // Draw the knobs whose value changed (or all after a resize).
  knobs.draw = function (force) {
    knobs.list.forEach(function (k) {
      if (!k.dirty && !force) return;
      var f = ui.fitCanvas(k.cv);
      k.dirty = false;
      drawKnob(f.ctx, f.w, f.h, k);
    });
  };

  var A0 = Math.PI * 0.75, A1 = Math.PI * 2.25; // 270 degree sweep, gap at the bottom
  function drawKnob(ctx, w, h, k) {
    var d = k.def, t = (k.value - d.min) / (d.max - d.min);
    var cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 5; // the 8 px glow stroke reaches R + 4
    ctx.clearRect(0, 0, w, h);
    // track
    ctx.lineCap = 'round';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.beginPath(); ctx.arc(cx, cy, R, A0, A1); ctx.stroke();
    // value arc (bipolar for tract size: from the centre)
    var from = d.key === 'tractSize' ? A0 + (A1 - A0) * 0.5 : A0, to = A0 + (A1 - A0) * t;
    if (Math.abs(to - from) > 0.001) {
      ctx.strokeStyle = d.color; ctx.globalAlpha = 0.25; ctx.lineWidth = 8;
      ctx.beginPath(); ctx.arc(cx, cy, R, Math.min(from, to), Math.max(from, to)); ctx.stroke();
      ctx.globalAlpha = 1; ctx.lineWidth = 3.5;
      ctx.beginPath(); ctx.arc(cx, cy, R, Math.min(from, to), Math.max(from, to)); ctx.stroke();
    }
    // body
    var r2 = R - 7;
    var g = ctx.createRadialGradient(cx - r2 * 0.35, cy - r2 * 0.45, r2 * 0.1, cx, cy, r2);
    g.addColorStop(0, '#2b3542'); g.addColorStop(0.7, '#141a22'); g.addColorStop(1, '#0b0f14');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, r2, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.beginPath(); ctx.arc(cx, cy, r2 - 1.5, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    // pointer
    var a = A0 + (A1 - A0) * t;
    ctx.strokeStyle = d.color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r2 * 0.25, cy + Math.sin(a) * r2 * 0.25);
    ctx.lineTo(cx + Math.cos(a) * (r2 - 2.5), cy + Math.sin(a) * (r2 - 2.5)); ctx.stroke();
  }
})();
