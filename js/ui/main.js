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
    ui.editor.onSelect = function () {
      pianoKey = null;
      var w = ui.song() && ui.song().words[ui.editor.selected];
      if (w) ui.piano.reveal(ui.noteToMidi(w.note));
    };
    initTopbar();
    initOverlays();
    initSamples();
    if (ui.touch) ui.touch.init(); // before the audio card so it says "Tap" on touch screens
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
    var sw = s && s.words && s.words[ui.editor.selected];
    if (sw) ui.piano.reveal(ui.noteToMidi(sw.note));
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
    ['helpOverlay', 'keysOverlay', 'sampleOverlay'].forEach(function (id) {
      var o = $(id);
      o.addEventListener('pointerdown', function (e) { if (e.target === o) closeOverlay(id); });
      o.querySelectorAll('[data-close]').forEach(function (b) { b.addEventListener('click', function () { closeOverlay(id); }); });
    });
    $('keysReset').addEventListener('click', function () { if (WP.setSetting) WP.setSetting('keys', WP.DEFAULT_KEYS || ui.DEFAULT_KEYS); });
    // Runs before core's key handler (window, capture): Esc closes dialogs, ? opens help.
    window.addEventListener('keydown', function (e) {
      if (menuOpen() && !openOverlayId()) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(true); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); menuMove(e.key === 'ArrowDown' ? 1 : -1); return; }
        // the menu is a small dialog too: performance keys must not sing behind it
        if (isPerfKey(e.code) && !(WP.capturing && WP.capturing())) { e.preventDefault(); e.stopPropagation(); }
        return;
      }
      var open = openOverlayId();
      if (open && e.key === 'Escape' && !(WP.capturing && WP.capturing())) {
        e.preventDefault(); e.stopImmediatePropagation(); closeOverlay(open); return;
      }
      if (e.key === 'Escape' && !$('popover').hidden && !ui.isField(e.target)) {
        e.preventDefault(); e.stopImmediatePropagation(); ui.editor.closePopover(); return;
      }
      if (!open && e.key === '?' && !ui.isField(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); openOverlay('helpOverlay'); return; }
      // A dialog is open: performance keys must not sing behind it (key capture in the Keys dialog still
      // gets every key, since core handles capture before actions).
      if (open && !(WP.capturing && WP.capturing()) && isPerfKey(e.code)) { e.preventDefault(); e.stopPropagation(); }
    }, true);

  }
  function isPerfKey(code) {
    var k = ui.keys();
    for (var a in k) if (k[a] === code) return true;
    return false;
  }
  function openOverlayId() {
    return !$('helpOverlay').hidden ? 'helpOverlay' : !$('keysOverlay').hidden ? 'keysOverlay' : !$('sampleOverlay').hidden ? 'sampleOverlay' : null;
  }
  function openOverlay(id) {
    closeMenu(false);
    renderKeysTable();
    if (WP.releaseAllKeys) WP.releaseAllKeys(); // a held Z/X must not stay stuck behind the dialog
    if (ui.touch && ui.touch.releaseAll) ui.touch.releaseAll();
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

  // ---------------- sample songs (WP.song.SAMPLES from js/perform/samples.js) ----------------
  // "Songs" opens a small menu; choosing a sample replaces the current song. When the current song is not
  // an untouched sample (i.e. it has the player's own words/notes), a small dialog asks first and offers
  // Export. Loading applies the sample's settings, stops preview/sound and starts again at word 0.
  function samples() {
    var S = WP.song && WP.song.SAMPLES;
    return Array.isArray(S) && typeof WP.song.sample === 'function' ? S : [];
  }
  ui.samples = samples;
  function songSig(s) {
    if (!s || !s.words) return '';
    return JSON.stringify([s.title || '', s.words.map(function (w) {
      return [w.text, w.ph || null, w.note, w.glide == null ? null : w.glide, w.len == null ? 1 : w.len, !!w.vib, !!w.accent, !!w.brk];
    })]);
  }
  // id of the sample the current song is an unedited copy of, or null
  var sigCache = {};
  function matchingSample(song) {
    var sig = songSig(song); if (!sig) return null;
    var list = samples();
    for (var i = 0; i < list.length; i++) {
      var id = list[i].id;
      if (sigCache[id] === undefined) { try { sigCache[id] = songSig(WP.song.sample(id)); } catch (e) { sigCache[id] = ''; } }
      if (sigCache[id] === sig) return id;
    }
    return null;
  }
  ui.matchingSample = function () { return matchingSample(ui.song()); };
  function menuOpen() { return !$('songsMenu').hidden; }
  function openMenu() {
    var menu = $('songsMenu'), btn = $('btnSongs'), list = samples();
    if (WP.releaseAllKeys) WP.releaseAllKeys();
    if (ui.touch && ui.touch.releaseAll) ui.touch.releaseAll();
    ui.editor.closePopover();
    menu.innerHTML = '';
    var cur = matchingSample(ui.song());
    if (!list.length) menu.appendChild(ui.el('div', 'menu-empty', 'No sample songs found'));
    list.forEach(function (smp) {
      var b = ui.el('button', 'menu-item' + (smp.id === cur ? ' current' : ''));
      b.type = 'button'; b.setAttribute('role', 'menuitem'); b.dataset.id = smp.id;
      b.appendChild(ui.el('span', 'mi-title', smp.title || smp.id));
      if (smp.credit) b.appendChild(ui.el('span', 'mi-credit', smp.credit));
      b.addEventListener('click', function () { chooseSample(smp.id); });
      menu.appendChild(b);
    });
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true'); btn.classList.add('active');
    var r = btn.getBoundingClientRect(), mw = menu.offsetWidth;
    menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw)) + 'px';
    menu.style.top = (r.bottom + 6) + 'px';
    var first = menu.querySelector('.menu-item'); if (first) first.focus();
  }
  function closeMenu(refocus) {
    var menu = $('songsMenu'); if (menu.hidden) return;
    menu.hidden = true;
    var btn = $('btnSongs'); btn.setAttribute('aria-expanded', 'false'); btn.classList.remove('active');
    if (refocus) btn.focus();
  }
  function menuMove(d) {
    var items = [].slice.call($('songsMenu').querySelectorAll('.menu-item')); if (!items.length) return;
    var i = items.indexOf(document.activeElement);
    items[(i + d + items.length) % items.length].focus();
  }
  ui.openSongsMenu = openMenu; ui.closeSongsMenu = function () { closeMenu(false); };
  var pendingSample = null;
  function chooseSample(id) {
    closeMenu(false);
    var smp = samples().filter(function (x) { return x.id === id; })[0];
    if (!smp) return;
    var cur = ui.song();
    // nothing of the player's own to lose: an empty song or an unedited sample
    if (!cur || !cur.words || !cur.words.length || matchingSample(cur)) { loadSample(id); return; }
    pendingSample = id;
    $('sampleTitle').textContent = 'Load “' + (smp.title || id) + '”?';
    $('sampleMsg').textContent = 'This replaces the current song “' + ((cur.title || 'Untitled')) + '” (' +
      cur.words.length + ' words) in the editor. To keep it, Export it to a .json file first.';
    openOverlay('sampleOverlay');
    $('sampleLoad').focus();
  }
  function loadSample(id) {
    var song = null;
    try { song = WP.song.sample(id); } catch (e) { console.error('sample', e); }
    if (!song) { toast('Could not load that sample'); return false; }
    if (WP.preview && WP.preview.playing && WP.preview.playing()) WP.preview.stop();
    var P = WP.perform;
    var st = P && P.state ? P.state() : null;
    if (st && st.phase && st.phase !== 'idle' && P.keyDown) P.keyDown('stop');
    var ly = $('lyrics'); if (document.activeElement === ly) ly.blur(); // flushes any pending lyric edit first
    ui.editor.closePopover();
    ui.editor.selected = 0;
    ui._song = song;
    if (P && P.setSong) { P.setSong(song, { applySettings: true }); if (P.setIndex) P.setIndex(0); }
    else if (WP.emit) WP.emit('song', song);
    $('chips').scrollTop = 0;
    toast('Loaded “' + (song.title || id) + '” · ' + song.words.length + ' words');
    return true;
  }
  ui.loadSample = loadSample;
  function initSamples() {
    var btn = $('btnSongs');
    btn.addEventListener('click', function () { if (menuOpen()) closeMenu(false); else openMenu(); });
    document.addEventListener('pointerdown', function (e) {
      if (menuOpen() && !$('songsMenu').contains(e.target) && !btn.contains(e.target)) closeMenu(false);
    }, true);
    window.addEventListener('resize', function () { closeMenu(false); });
    $('sampleLoad').addEventListener('click', function () {
      var id = pendingSample; pendingSample = null;
      closeOverlay('sampleOverlay');
      if (id) loadSample(id);
    });
    $('sampleExport').addEventListener('click', function () {
      if (WP.storage && WP.storage.exportJson) WP.storage.exportJson(ui.song());
    });
    if (!samples().length) btn.title = 'Sample songs (none loaded)';
  }

  // ---------------- audio start / state ----------------
  // State comes from the engine's 'audio' event ('running'|'suspended'|'interrupted'|'closed'|'failed');
  // before the first event it is derived from WP.voice.started and the context's own state.
  var audioEvt = null;
  function audioState() {
    var V = WP.voice;
    if (!V || !V.started) return audioEvt === 'failed' ? 'failed' : 'off';
    if (audioEvt) return audioEvt;
    return (V.ctx && V.ctx.state) || 'running';
  }
  function audioOn() { return audioState() === 'running'; }
  ui.audioState = audioState;
  var starting = null;
  function resumeAudio() {
    var V = WP.voice;
    if (typeof V.resume === 'function') return Promise.resolve(V.resume());
    if (V.ctx && V.ctx.resume && V.ctx.state !== 'closed') return V.ctx.resume();
    return Promise.resolve();
  }
  function ensureAudio() {
    if (!WP.voice || !WP.voice.start) return Promise.resolve();
    var st = audioState();
    if (st === 'running') return Promise.resolve();
    if (WP.voice.started && st !== 'closed') return resumeAudio().then(updateAudioState);
    if (starting) return starting;
    var btn = $('startAudio');
    btn.classList.add('busy');
    // start() is called synchronously, inside the user gesture: iOS Safari only lets an AudioContext made or
    // resumed within the gesture itself make sound (a later microtask can be too late).
    var p;
    try { p = Promise.resolve(WP.voice.start()); } catch (e) { p = Promise.reject(e); }
    starting = p.then(function () {
      starting = null; btn.classList.remove('busy'); updateAudioState();
    }, function (e) {
      starting = null; btn.classList.remove('busy');
      audioEvt = 'failed'; startError = (e && e.message) || String(e);
      updateAudioState();
      throw e;
    });
    return starting;
  }
  ui.ensureAudio = ensureAudio;
  var startError = '';
  // error text for a failed start: ours, or one the engine kept (when the start came from elsewhere)
  function failText() {
    if (startError) return startError;
    var V = WP.voice, e = V && (V.error || V.lastError);
    if (e) return (e && e.message) || String(e);
    var se = V && V.startErrors;
    return se && se.length ? se.map(function (x) { return x.mode + ': ' + x.error; }).join('; ') : '';
  }
  function initAudioStart() {
    var btn = $('startAudio');
    btn.addEventListener('click', function () { ensureAudio().catch(function (e) { console.error('audio start failed', e); }); });
    if (WP.on) WP.on('audio', function (e) {
      audioEvt = e && e.state ? e.state : null;
      if (audioEvt === 'running') startError = '';
      updateAudioState();
    });
    // Any first click elsewhere is also a user gesture: start audio then (not in ?test=1, so tests stay silent).
    if (!WP.test) {
      document.addEventListener('pointerdown', function first() {
        document.removeEventListener('pointerdown', first, true);
        if (audioState() === 'off') ensureAudio().catch(function () { /* the card shows the error */ });
      }, true);
    }
    updateAudioState();
  }
  var AUDIO_UI = {
    off: ['AUDIO OFF', '', 'Click to start audio', 'Browsers need one click before they can make sound'],
    running: ['AUDIO ON', 'on', '', ''],
    suspended: ['PAUSED', 'warn', 'Click to resume audio', 'The browser paused the sound engine'],
    interrupted: ['INTERRUPTED', 'warn', 'Click to resume audio', 'Another app or the system took the audio device'],
    closed: ['AUDIO CLOSED', 'err', 'Click to restart audio', 'The sound engine was shut down'],
    failed: ['AUDIO FAILED', 'err', 'Audio could not start', 'Click to retry']
  };
  var lastAudio = null;
  function updateAudioState() {
    var st = audioState();
    if (!WP.voice || !WP.voice.start) st = 'off';
    var err = st === 'failed' ? failText() : '';
    var key = st + '|' + err;
    if (key === lastAudio) return;
    lastAudio = key;
    var u = AUDIO_UI[st] || AUDIO_UI.suspended;
    document.body.classList.toggle('audio-on', st === 'running');
    document.body.dataset.audio = st;
    var led = $('audioLed');
    led.classList.toggle('on', u[1] === 'on');
    led.classList.toggle('warn', u[1] === 'warn');
    led.classList.toggle('err', u[1] === 'err');
    led.querySelector('span').textContent = u[0];
    led.title = 'Audio engine: ' + st;
    var btn = $('startAudio');
    var tap = ui.touch && ui.touch.enabled;
    var txt = u[2] || 'Click to start audio', sub = u[3];
    if (tap) { txt = txt.replace(/^Click/, 'Tap'); sub = sub.replace(/one click/, 'one tap').replace(/^Click/, 'Tap'); }
    btn.querySelector('.sa-text').textContent = txt;
    if (!WP.voice || !WP.voice.start) sub = 'Voice engine not loaded';
    else if (st === 'failed' && err) sub = err + (tap ? ' (tap to retry)' : ' (click to retry)');
    btn.querySelector('.sa-sub').textContent = sub;
    btn.classList.toggle('warn', u[1] === 'warn' || u[1] === 'err');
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
    if (ui.touch && ui.touch.update) ui.touch.update(audioState());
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
