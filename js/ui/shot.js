// WP.ui.shot(): a PNG data URL of the whole UI, made by painting the page onto one canvas: panel
// backgrounds and borders from computed styles, every canvas as it is, and the visible text (labels,
// chips, inputs, buttons). Not a full browser renderer, but it shows everything a person would see.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};

  function visible(el, cs) {
    if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false;
    if (el.hidden) return false;
    return true;
  }
  function radius(cs) { return parseFloat(cs.borderTopLeftRadius) || 0; }
  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function bgColor(cs) {
    var c = cs.backgroundColor;
    if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) return c;
    // gradients: take the first colour stop as a flat approximation
    var m = /(rgba?\([^)]*\)|#[0-9a-f]{3,8})/i.exec(cs.backgroundImage || '');
    return m ? m[1] : null;
  }

  function paintElement(ctx, el, clip) {
    var cs = getComputedStyle(el);
    if (!visible(el, cs)) return;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    var bg = bgColor(cs), rad = radius(cs);
    if (bg) { ctx.fillStyle = bg; rr(ctx, r.left, r.top, r.width, r.height, rad); ctx.fill(); }
    var bw = parseFloat(cs.borderTopWidth) || 0;
    if (bw > 0 && cs.borderTopStyle !== 'none') {
      ctx.strokeStyle = cs.borderTopColor; ctx.lineWidth = bw;
      if (cs.borderTopStyle === 'dashed') ctx.setLineDash([4, 3]);
      rr(ctx, r.left + bw / 2, r.top + bw / 2, r.width - bw, r.height - bw, rad); ctx.stroke();
      ctx.setLineDash([]);
    }
    if (el.tagName === 'CANVAS') {
      try { ctx.drawImage(el, r.left, r.top, r.width, r.height); } catch (e) { /* tainted or empty */ }
      return;
    }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') { paintField(ctx, el, cs, r); return; }
    // text nodes directly inside this element
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && n.nodeValue.trim()) paintText(ctx, n, cs, clip);
    }
    var pseudo = getComputedStyle(el, '::before');
    if (pseudo && pseudo.content && pseudo.content !== 'none' && pseudo.content !== 'normal' && /^".+"$/.test(pseudo.content)) {
      ctx.font = pseudo.font || (pseudo.fontWeight + ' ' + pseudo.fontSize + ' ' + pseudo.fontFamily);
      ctx.fillStyle = pseudo.color; ctx.textBaseline = 'middle';
      ctx.fillText(pseudo.content.slice(1, -1), r.right - ctx.measureText(pseudo.content).width - 2, r.top);
    }
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) {
      var ccs = getComputedStyle(c);
      if (ccs.overflow === 'hidden' || ccs.overflowY === 'auto') {
        var cr = c.getBoundingClientRect();
        ctx.save(); ctx.beginPath(); ctx.rect(cr.left, cr.top, cr.width, cr.height); ctx.clip();
        paintElement(ctx, c, cr);
        ctx.restore();
      } else paintElement(ctx, c, clip);
    }
  }

  function font(cs) { return cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily; }

  function paintText(ctx, node, cs, clip) {
    var range = document.createRange();
    range.selectNodeContents(node);
    var rects = range.getClientRects();
    ctx.font = font(cs); ctx.fillStyle = cs.color; ctx.textBaseline = 'middle';
    if (cs.textShadow && cs.textShadow !== 'none') {
      var m = /(rgba?\([^)]*\))/.exec(cs.textShadow); ctx.shadowColor = m ? m[1] : 'transparent'; ctx.shadowBlur = 10;
    }
    var text = node.nodeValue.replace(/\s+/g, ' ');
    if (cs.textTransform === 'uppercase') text = text.toUpperCase();
    if (rects.length <= 1) {
      var r = rects[0] || range.getBoundingClientRect();
      ctx.fillText(text.trim(), r.left, r.top + r.height / 2);
    } else {
      // wrapped text: split words across the line boxes
      var wordsArr = text.trim().split(' '), wi = 0;
      for (var i = 0; i < rects.length && wi < wordsArr.length; i++) {
        var line = '', rc = rects[i];
        while (wi < wordsArr.length) {
          var t = line ? line + ' ' + wordsArr[wi] : wordsArr[wi];
          if (line && ctx.measureText(t).width > rc.width + 2) break;
          line = t; wi++;
        }
        ctx.fillText(line, rc.left, rc.top + rc.height / 2);
      }
    }
    ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
  }

  function paintField(ctx, el, cs, r) {
    if (el.type === 'checkbox') {
      ctx.strokeStyle = '#3fe0ff'; ctx.lineWidth = 1; ctx.strokeRect(r.left + 1, r.top + 1, r.width - 2, r.height - 2);
      if (el.checked) { ctx.fillStyle = '#3fe0ff'; ctx.fillRect(r.left + 3, r.top + 3, r.width - 6, r.height - 6); }
      return;
    }
    if (el.type === 'file' || el.hidden) return;
    var val = el.value, placeholder = !val;
    if (placeholder) val = el.placeholder || '';
    if (!val) return;
    var pl = parseFloat(cs.paddingLeft) || 0, pt = parseFloat(cs.paddingTop) || 0, lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
    ctx.save();
    ctx.beginPath(); ctx.rect(r.left, r.top, r.width, r.height); ctx.clip();
    ctx.font = font(cs); ctx.fillStyle = placeholder ? 'rgba(140,150,165,0.6)' : cs.color; ctx.textBaseline = 'middle';
    if (el.tagName === 'TEXTAREA') {
      var y = r.top + pt + lh / 2 - el.scrollTop, maxW = r.width - pl * 2;
      val.split('\n').forEach(function (line) {
        var wordsArr = line.split(' '), cur = '';
        wordsArr.forEach(function (w) {
          var t = cur ? cur + ' ' + w : w;
          if (cur && ctx.measureText(t).width > maxW) { ctx.fillText(cur, r.left + pl, y); y += lh; cur = w; } else cur = t;
        });
        ctx.fillText(cur, r.left + pl, y); y += lh;
      });
    } else {
      var x = r.left + pl;
      if (cs.textAlign === 'center') { ctx.textAlign = 'center'; x = r.left + r.width / 2; }
      ctx.fillText(val, x, r.top + r.height / 2);
    }
    ctx.restore();
  }

  // Returns a PNG data URL (synchronously; the debug hook wraps it in a Promise).
  ui.shot = function () {
    if (ui.frame) ui.frame(performance.now()); // make sure canvases are current
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = window.innerWidth, h = window.innerHeight;
    var cv = document.createElement('canvas');
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    var ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.fillStyle = getComputedStyle(document.body).backgroundColor || '#05070a';
    ctx.fillRect(0, 0, w, h);
    var app = document.getElementById('app');
    paintElement(ctx, app, null);
    // floating layers (popover, tooltip, overlays) on top
    ['popover', 'knobTip', 'helpOverlay', 'keysOverlay'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && !el.hidden && el.parentNode !== app) paintElement(ctx, el, null);
    });
    return cv.toDataURL('image/png');
  };
})();
