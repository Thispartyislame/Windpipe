// Windpipe UI boot (loads last): wires the panels to WP's song, settings, performer, preview, storage and
// voice meters, shows the "Click to start audio" state and runs the 60 fps render loop.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};
  var $ = function (id) { return document.getElementById(id); };

  var liveMeter = null, testMeter = null;
  var demo = /[?&]demo=1(&|$)/.test(location.search);
  var resized = true;
  ui.stats = { frames: 0, avgMs: 0, maxMs: 0, fps: 0, last: [], iv: [] };

  ui.ACTIONS = [
    ['next', 'Sing next word', 'hold to sustain, release to finish'],
    ['vib', 'Vibrato', 'hold; eases in and out'],
    ['back', 'Step back', 'one word, no sound'],
    ['home', 'Back to start', ''],
    ['stop', 'Stop', 'silence now']
  ];

  // Inject a meter for tests/screenshots (null = back to live/neutral).
  ui.setMeter = function (m) { testMeter = m || null; };

  function boot() {
    ui.head.init($('headCanvas'));
    ui.scope.init($('scopeCanvas'));
    ui.spectrum.init($('specCanvas'));
    ui.readout.init();
    ui.knobs.init($('knobs'));
    ui.piano.init($('pianoCanvas'), function (midi) {
      var s = ui.song(); if (!s || !s.words.length) return;
      ui.editor.setNote(ui.editor.selected, ui.midiToNote(midi));
    });
    ui.editor.init({ lyrics: $('lyrics'), chips: $('chips'), popover: $('popover'), fill: $('btnFill') });
    ui.editor.onSelect = function () { pianoKey = null; };
    initTopbar();
    initOverlays();
    initAudioStart();

    if (WP.on) {
      WP.on('song', onSong);
      WP.on('settings', onSettings);
      WP.on('meter', function (m) { liveMeter = m; ui._lastMeter = m; });
      WP.on('preview', function (e) { setPlaying(!!(e && e.playing)); });
      WP.on('capture', renderKeysTable);
    }
    // no song from storage (e.g. perform missing): fall back to the song model's starter song
    if (!ui.song() && WP.song && WP.song.starter) ui.commitSong(WP.song.starter());
    onSong(); onSettings();

    if (window.ResizeObserver) new ResizeObserver(function () { resized = true; }).observe($('app'));
    window.addEventListener('resize', function () { resized = true; });
    requestAnimationFrame(loop);
    ui.ready = true;
    if (WP.emit) WP.emit('ui', { ready: true });
  }

  // ---------------- song / settings ----------------
  function onSong() {
    var s = ui.song();
    ui.editor.setLyricsText(s);
    ui.editor.render();
    ui.piano.fitSong(s);
    pianoKey = null;
    var t = $('songTitle');
    if (document.activeElement !== t) t.value = (s && s.title) || '';
    var tp = $('tempo');
    if (document.activeElement !== tp) tp.value = Math.round((s && s.tempo) || WP.settings.tempo || 90);
  }
  function onSettings() {
    var st = WP.settings || {};
    $('loop').checked = !!st.loop;
    var tp = $('tempo');
    var s = ui.song();
    if (document.activeElement !== tp && !(s && s.tempo)) tp.value = Math.round(st.tempo || 90);
    renderKeyHints();
    renderKeysTable();
  }

  // ---------------- top bar ----------------
  function initTopbar() {
    $('songTitle').addEventListener('change', function () {
      var s = ui.song(); if (!s) return;
      s.title = this.value.trim() || 'Untitled';
      ui.commitSong(s);
    });
    $('tempo').addEventListener('change', function () {
      var v = ui.clamp(Math.round(+this.value || 90), 40, 240);
      this.value = v;
      var s = ui.song();
      if (s) s.tempo = v;
      if (WP.setSetting) WP.setSetting('tempo', v);
      if (s) ui.commitSong(s);
    });
    $('loop').addEventListener('change', function () { if (WP.setSetting) WP.setSetting('loop', this.checked); });
    $('btnPlay').addEventListener('click', function () {
      if (!WP.preview) return;
      if (WP.preview.playing && WP.preview.playing()) { WP.preview.stop(); setPlaying(false); return; }
      ensureAudio().then(function () { return WP.preview.play(); }).then(function (ok) { setPlaying(!!ok && WP.preview.playing()); })
        .catch(function (e) { toast('Preview failed: ' + (e && e.message || e)); });
    });
    $('btnExport').addEventListener('click', function () {
      if (WP.storage && WP.storage.exportJson) WP.storage.exportJson(ui.song());
    });
    $('btnImport').addEventListener('click', function () { $('importFile').click(); });
    $('importFile').addEventListener('change', function () {
      var f = this.files && this.files[0]; this.value = '';
      if (!f || !WP.storage || !WP.storage.importJson) return;
      WP.storage.importJson(f).then(function (r) {
        if (r && r.ok) { ui.editor.selected = 0; toast('Loaded \u201c' + r.song.title + '\u201d'); }
        else toast((r && r.error) || 'Import failed');
      });
    });
    $('btnHelp').addEventListener('click', function () { openOverlay('helpOverlay'); });
    $('btnKeys').addEventListener('click', function () { openOverlay('keysOverlay'); });
  }
  function setPlaying(on) {
    var b = $('btnPlay');
    b.classList.toggle('active', on);
    b.querySelector('.lbl').textContent = on ? 'Stop' : 'Play';
  }

  function renderKeyHints() {
    var k = ui.keys(), host = $('keyHints');
    var html = [['next', 'sing next'], ['vib', 'vibrato'], ['back', 'back'], ['home', 'start'], ['stop', 'stop']].map(function (p, i) {
      return '<span class="' + (i > 1 ? 'kh-minor' : '') + '" title="' + p[1] + '"><kbd>' + esc(ui.keyLabel(k[p[0]])) + '</kbd><span class="kh-txt">' + p[1] + '</span></span>';
    }).join('');
    if (host._html !== html) { host._html = html; host.innerHTML = html; }
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // ---------------- overlays: help, keys ----------------
  function initOverlays() {
    ['helpOverlay', 'keysOverlay'].forEach(function (id) {
      var o = $(id);
      o.addEventListener('pointerdown', function (e) { if (e.target === o) closeOverlay(id); });
      o.querySelectorAll('[data-close]').forEach(function (b) { b.addEventListener('click', function () { closeOverlay(id); }); });
    });
    $('keysReset').addEventListener('click', function () { if (WP.setSetting) WP.setSetting('keys', WP.DEFAULT_KEYS || ui.DEFAULT_KEYS); });
    // Runs before core's key handler (window, capture): Esc closes dialogs, ? opens help.
    window.addEventListener('keydown', function (e) {
      var open = openOverlayId();
      if (open && e.key === 'Escape' && !(WP.capturing && WP.capturing())) {
        e.preventDefault(); e.stopImmediatePropagation(); closeOverlay(open); return;
      }
      if (e.key === 'Escape' && !$('popover').hidden && !ui.isField(e.target)) {
        e.preventDefault(); e.stopImmediatePropagation(); ui.editor.closePopover(); return;
      }
      if (!open && e.key === '?' && !ui.isField(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); openOverlay('helpOverlay'); }
    }, true);
  }
  function openOverlayId() { return !$('helpOverlay').hidden ? 'helpOverlay' : !$('keysOverlay').hidden ? 'keysOverlay' : null; }
  function openOverlay(id) {
    renderKeysTable();
    $(id).hidden = false;
    var b = $(id).querySelector('[data-close]'); if (b) b.focus();
  }
  function closeOverlay(id) {
    if (WP.cancelCapture && WP.capturing && WP.capturing()) WP.cancelCapture();
    $(id).hidden = true;
  }
  function renderKeysTable() {
    var k = ui.keys(), cap = WP.capturing ? WP.capturing() : null;
    var help = $('helpKeys');
    help.innerHTML = ui.ACTIONS.map(function (a) {
      return '<tr><td><kbd>' + esc(ui.keyLabel(k[a[0]])) + '</kbd></td><td>' + esc(a[1]) + (a[2] ? ' <span style="color:var(--dim)">\u2013 ' + esc(a[2]) + '</span>' : '') + '</td></tr>';
    }).join('') + '<tr><td><kbd>?</kbd></td><td>This help</td></tr>';
    var t = $('keysTable');
    t.innerHTML = '';
    ui.ACTIONS.forEach(function (a) {
      var tr = document.createElement('tr');
      var td1 = document.createElement('td'), td2 = document.createElement('td');
      var b = ui.el('button', 'btn' + (cap === a[0] ? ' listening' : ''), cap === a[0] ? 'press a key\u2026' : ui.keyLabel(k[a[0]]));
      b.type = 'button'; b.dataset.action = a[0];
      b.addEventListener('click', function () {
        if (!WP.captureKey) return;
        b.blur(); // keys typed on a focused button still reach core's handler; blur keeps Space/Enter free
        WP.captureKey(a[0], function () { renderKeysTable(); renderKeyHints(); });
        renderKeysTable();
      });
      td1.appendChild(b); td2.textContent = a[1];
      tr.appendChild(td1); tr.appendChild(td2); t.appendChild(tr);
    });
  }

  // ---------------- audio start ----------------
  function audioOn() { return !!(WP.voice && WP.voice.started); }
  var starting = null;
  function ensureAudio() {
    if (audioOn() || !WP.voice || !WP.voice.start) return Promise.resolve();
    if (starting) return starting;
    var btn = $('startAudio');
    btn.classList.add('busy');
    starting = Promise.resolve().then(function () { return WP.voice.start(); }).then(function () {
      starting = null; btn.classList.remove('busy'); updateAudioState();
    }, function (e) {
      starting = null; btn.classList.remove('busy');
      btn.querySelector('.sa-sub').textContent = 'Audio could not start: ' + (e && e.message || e) + ' (click to retry)';
      throw e;
    });
    return starting;
  }
  function initAudioStart() {
    var btn = $('startAudio');
    if (!WP.voice || !WP.voice.start) btn.querySelector('.sa-sub').textContent = 'Voice engine not loaded';
    btn.addEventListener('click', function () { ensureAudio().catch(function (e) { console.error('audio start failed', e); }); });
    // Any first click elsewhere is also a user gesture: start audio then (not in ?test=1, so tests stay silent).
    if (!WP.test) {
      document.addEventListener('pointerdown', function first() {
        document.removeEventListener('pointerdown', first, true);
        if (!audioOn()) ensureAudio().catch(function () { /* the overlay shows the error */ });
      }, true);
    }
  }
  var lastAudio = null;
  function updateAudioState() {
    var on = audioOn();
    if (on === lastAudio) return;
    lastAudio = on;
    document.body.classList.toggle('audio-on', on);
    var led = $('audioLed');
    led.classList.toggle('on', on);
    led.querySelector('span').textContent = on ? 'AUDIO ON' : 'AUDIO OFF';
  }

  // ---------------- toast ----------------
  var toastEl = null, toastT = 0;
  function toast(msg) {
    if (!toastEl) { toastEl = ui.el('div', 'toast'); document.body.appendChild(toastEl); }
    toastEl.textContent = msg; toastEl.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { toastEl.hidden = true; }, 3500);
  }
  ui.toast = toast;

  // ---------------- demo meter (?demo=1 with no audio) ----------------
  var DEMO_SEQ = ['neutral', 'a', 'i', 'u', 's', 'm', 'a', 'k'];
  function demoMeter(now) {
    var period = 1100, t = now / period, i = Math.floor(t) % DEMO_SEQ.length, f = t - Math.floor(t);
    var A = ui.head.SHAPES[DEMO_SEQ[i]], B = ui.head.SHAPES[DEMO_SEQ[(i + 1) % DEMO_SEQ.length]];
    var e = f < 0.6 ? 0 : (f - 0.6) / 0.4; e = e * e * (3 - 2 * e);
    var c = {}, k;
    for (k in ui.head.NEUTRAL) {
      var a = A[k] != null ? A[k] : ui.head.NEUTRAL[k], b = B[k] != null ? B[k] : ui.head.NEUTRAL[k];
      c[k] = a + (b - a) * e;
    }
    var f0 = 196 * Math.pow(2, (Math.sin(now / 900) * 4) / 12) * (1 + 0.006 * Math.sin(now / 1000 * 2 * Math.PI * 5.5));
    var m = ui.head.fakeMeter(c, { f0: f0, phase: now / 7, rms: 0.08 + 0.05 * Math.sin(now / 300) });
    return m;
  }

  // ---------------- render loop ----------------
  var pianoKey = null;
  ui.frame = function (now) {
    var t0 = performance.now();
    updateAudioState();
    var m = testMeter || (liveMeter && audioOn() ? liveMeter : null) || (demo ? demoMeter(now) : null);
    // performance position
    var P = WP.perform, ws = (ui.song() && ui.song().words) || [];
    var cursor = -1, sounding = -1;
    if (P) {
      cursor = typeof P.index === 'number' ? P.index : -1;
      var st = P.state ? P.state() : null;
      if (st && st.phase && st.phase !== 'idle' && P.current >= 0) sounding = P.current;
    }
    // canvases (reads layout first, then draws)
    ui.head.draw(m, now);
    ui.scope.draw(m);
    ui.spectrum.draw(m);
    var target = sounding >= 0 && ws[sounding] ? ws[sounding].note : (ws[cursor] ? ws[cursor].note : null);
    ui.readout.update(m, target);
    var sel = ws[ui.editor.selected];
    var live = m && m.f0 > 30 && m.rms > 0.002 ? ui.hzToMidi(m.f0) : null;
    var pst = {
      sounding: sounding >= 0 && ws[sounding] ? ui.noteToMidi(ws[sounding].note) : null,
      selected: sel ? ui.noteToMidi(sel.note) : null,
      live: live
    };
    var key = pst.sounding + '|' + pst.selected + '|' + (live == null ? '' : live.toFixed(2)) + '|' + ui.piano.hover + '|' + (ui.piano.flash && now - ui.piano.flash.t < 300);
    if (key !== pianoKey || resized) { pianoKey = key; ui.piano.draw(pst); }
    ui.knobs.draw(resized);
    resized = false;
    // DOM: highlight + HUD
    ui.editor.setPerf(cursor, sounding);
    hud(ws, cursor, sounding);
    // stats over the last 120 frames: JS work per frame and the interval between frames
    var S = ui.stats, dt = performance.now() - t0;
    S.frames++;
    if (S.frames > 10) {
      S.last.push(dt); if (S.last.length > 120) S.last.shift();
      if (S._prev) { S.iv.push(now - S._prev); if (S.iv.length > 120) S.iv.shift(); }
      var sum = 0, mx = 0, isum = 0;
      for (var i = 0; i < S.last.length; i++) { sum += S.last[i]; if (S.last[i] > mx) mx = S.last[i]; }
      for (i = 0; i < S.iv.length; i++) isum += S.iv[i];
      S.avgMs = sum / S.last.length; S.maxMs = mx;
      S.fps = S.iv.length ? 1000 / (isum / S.iv.length) : 0;
    }
    S._prev = now;
  };
  var hudKey = null;
  function hud(ws, cursor, sounding) {
    var key = cursor + '|' + sounding + '|' + ws.length + '|' + (ws[cursor] && ws[cursor].text) + '|' + (ws[sounding] && ws[sounding].text);
    if (key === hudKey) return;
    hudKey = key;
    var nowW = sounding >= 0 && ws[sounding] ? ws[sounding] : null;
    var nextW = ws[cursor] || null;
    $('hudNow').textContent = nowW ? nowW.text + '  \u00b7 ' + nowW.note : '\u00a0';
    var loop = WP.settings && WP.settings.loop;
    $('hudNext').textContent = nextW ? nextW.text : (ws.length ? (loop ? (ws[0].text + ' \u21bb') : 'end') : '\u2014');
    $('hudPos').textContent = ws.length ? 'word ' + Math.min(cursor + 1, ws.length) + ' / ' + ws.length + (nextW ? '  \u00b7  ' + nextW.note : '') : '';
  }
  function loop(now) {
    try { ui.frame(now); } catch (e) { console.error('ui frame', e); }
    requestAnimationFrame(loop);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
