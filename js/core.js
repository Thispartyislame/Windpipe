// Windpipe core: the WP namespace, seeded RNG, event bus, settings (persisted), note helpers,
// ?test=1 flag and the global key listener (forwards keys to WP.perform, ignores repeat and text fields).
// Plain classic script; loads first.
(function (root) {
  'use strict';
  var WP = root.WP = root.WP || {};

  // ---------- small helpers ----------
  WP.clamp = function (v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; };
  WP.clone = function (o) { return o == null ? o : JSON.parse(JSON.stringify(o)); };

  // ---------- seeded RNG (sfc32 with a splitmix-style seed expansion) ----------
  function mix32(n) {
    n = (n + 0x9e3779b9) | 0;
    var z = n;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  }
  WP.makeRng = function (seed) {
    seed = (Number(seed) || 0) >>> 0;
    var a = mix32(seed), b = mix32(a ^ 0x1b873593), c = mix32(b ^ 0x27d4eb2f), d = 1;
    function rng() {
      var t = (((a + b) | 0) + d) | 0;
      d = (d + 1) | 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) | 0;
      c = (c << 21) | (c >>> 11);
      c = (c + t) | 0;
      return (t >>> 0) / 4294967296;
    }
    for (var i = 0; i < 12; i++) rng(); // warm up
    return rng;
  };
  var mainRng = WP.makeRng(1);
  WP.seedValue = 1;
  WP.seed = function (n) { WP.seedValue = (Number(n) || 0) >>> 0; mainRng = WP.makeRng(WP.seedValue); };
  WP.rand = function () { return mainRng(); };

  // ---------- event bus ----------
  var handlers = {};
  WP.on = function (name, fn) { (handlers[name] = handlers[name] || []).push(fn); return fn; };
  WP.off = function (name, fn) {
    var list = handlers[name]; if (!list) return;
    var i = list.indexOf(fn); if (i >= 0) list.splice(i, 1);
  };
  WP.emit = function (name, data) {
    var list = handlers[name]; if (!list) return;
    list = list.slice();
    for (var i = 0; i < list.length; i++) {
      try { list[i](data); } catch (e) { if (root.console) console.error('WP.emit ' + name + ':', e); }
    }
  };

  // ---------- test mode ----------
  var search = (root.location && root.location.search) || '';
  WP.test = /[?&]test=1(&|$)/.test(search);
  if (WP.test) WP.seed(1);

  // ---------- storage (localStorage may throw on file:// or when full) ----------
  WP.store = {
    get: function (key) {
      try { var s = root.localStorage && root.localStorage.getItem(key); return s ? JSON.parse(s) : null; }
      catch (e) { return null; }
    },
    set: function (key, value) {
      try { if (root.localStorage) root.localStorage.setItem(key, JSON.stringify(value)); return true; }
      catch (e) { return false; }
    },
    remove: function (key) { try { if (root.localStorage) root.localStorage.removeItem(key); } catch (e) {} }
  };

  // ---------- settings ----------
  // Numeric settings with range and default; `loop` bool; `keys` action -> KeyboardEvent.code.
  WP.SETTINGS_SPEC = {
    tenseness: { min: 0, max: 1, def: 0.6, sound: true },
    breath: { min: 0, max: 1, def: 0.15, sound: true },
    tractSize: { min: 0.8, max: 1.2, def: 1.0, sound: true },
    vibRate: { min: 3, max: 8, def: 5.5, sound: true },
    vibDepth: { min: 0, max: 100, def: 35, sound: true },
    glide: { min: 0, max: 300, def: 60, sound: false },
    volume: { min: 0, max: 1, def: 0.8, sound: true },
    room: { min: 0, max: 1, def: 0.15, sound: true },
    tempo: { min: 40, max: 240, def: 90, sound: false }
  };
  WP.DEFAULT_KEYS = { next: 'KeyZ', vib: 'KeyX', back: 'Backspace', home: 'Home', stop: 'Escape' };
  WP.KEY_ACTIONS = ['next', 'vib', 'back', 'home', 'stop'];
  // Settings that go to the voice as {type:'set'} events.
  WP.SOUND_SETTINGS = Object.keys(WP.SETTINGS_SPEC).filter(function (k) { return WP.SETTINGS_SPEC[k].sound; });

  WP.defaultSettings = function () {
    var s = {};
    for (var k in WP.SETTINGS_SPEC) s[k] = WP.SETTINGS_SPEC[k].def;
    s.loop = false;
    s.keys = Object.assign({}, WP.DEFAULT_KEYS);
    return s;
  };

  // Returns a clean value for key k, or undefined if v is unusable.
  WP.cleanSetting = function (k, v) {
    var spec = WP.SETTINGS_SPEC[k];
    if (spec) {
      v = Number(v);
      return isFinite(v) ? WP.clamp(v, spec.min, spec.max) : undefined;
    }
    if (k === 'loop') {
      if (typeof v === 'string') v = v.trim().toLowerCase();
      if (v === true || v === 1 || v === 'true' || v === '1' || v === 'on' || v === 'yes') return true;
      if (v === false || v === 0 || v === 'false' || v === '0' || v === 'off' || v === 'no' || v == null || v === '') return false;
      return undefined;
    }
    if (k === 'keys') {
      if (!v || typeof v !== 'object') return undefined;
      // Each action gets its saved code if it is a usable string not already taken by an earlier action;
      // otherwise its default. If a default then collides with a saved code, fall back to all defaults.
      var keys = {}, used = {};
      WP.KEY_ACTIONS.forEach(function (a) {
        var c = v[a];
        if (typeof c === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(c) && !used[c]) { keys[a] = c; used[c] = a; }
      });
      var clash = false;
      WP.KEY_ACTIONS.forEach(function (a) {
        if (keys[a]) return;
        var d = WP.DEFAULT_KEYS[a];
        if (used[d]) clash = true; else { keys[a] = d; used[d] = a; }
      });
      return clash ? Object.assign({}, WP.DEFAULT_KEYS) : keys;
    }
    return undefined;
  };

  var SETTINGS_KEY = 'windpipe.settings';
  WP.settings = WP.defaultSettings();
  (function loadSettings() {
    var saved = WP.store.get(SETTINGS_KEY);
    if (!saved || typeof saved !== 'object') return;
    for (var k in saved) {
      var v = WP.cleanSetting(k, saved[k]);
      if (v !== undefined) WP.settings[k] = v;
    }
  })();
  WP.saveSettings = function () { return WP.store.set(SETTINGS_KEY, WP.settings); };

  WP.setSetting = function (k, v) {
    var c = WP.cleanSetting(k, v);
    if (c === undefined) return false;
    WP.settings[k] = c;
    WP.saveSettings();
    WP.emit('settings', WP.settings);
    return true;
  };
  WP.resetSettings = function () {
    WP.settings = WP.defaultSettings();
    WP.saveSettings();
    WP.emit('settings', WP.settings);
  };

  // ---------- notes ----------
  var NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  // 'A4' -> 69, 'Bb2' -> 46, 'F#3' -> 54, 'c#4' ok, '♯'/'♭' ok. Numbers pass through. null if invalid.
  WP.noteToMidi = function (note) {
    if (typeof note === 'number') return isFinite(note) ? note : null;
    if (typeof note !== 'string') return null;
    var m = /^\s*([A-Ga-g])\s*(##|bb|#|b|♯|♭)?\s*(-?\d+)\s*$/.exec(note);
    if (!m) return null;
    var acc = m[2] || '';
    var off = acc === '#' || acc === '♯' ? 1 : acc === 'b' || acc === '♭' ? -1 : acc === '##' ? 2 : acc === 'bb' ? -2 : 0;
    var midi = (parseInt(m[3], 10) + 1) * 12 + STEP[m[1].toUpperCase()] + off;
    return midi >= 0 && midi <= 127 ? midi : null;
  };
  WP.midiToNote = function (midi) {
    midi = Math.round(midi);
    return NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  };
  WP.midiToHz = function (midi) { return 440 * Math.pow(2, (midi - 69) / 12); };
  WP.hzToMidi = function (hz) { return 69 + 12 * Math.log(hz / 440) / Math.LN2; };
  WP.noteToHz = function (note) { var m = WP.noteToMidi(note); return m == null ? null : WP.midiToHz(m); };
  // Singable range for a word's note: C1 (24) .. C6 (84).
  WP.NOTE_MIN = 24; WP.NOTE_MAX = 84;
  WP.noteInRange = function (note) { var m = WP.noteToMidi(note); return m != null && m >= WP.NOTE_MIN && m <= WP.NOTE_MAX; };
  // Normalises a word note ('bb2' -> 'A#2'); null if invalid or outside the singable range.
  WP.normNote = function (note) { return WP.noteInRange(note) ? WP.midiToNote(WP.noteToMidi(note)) : null; };
  // {note:'A3', cents:+4} for a frequency.
  WP.hzToNote = function (hz) {
    if (!(hz > 0)) return null;
    var m = WP.hzToMidi(hz), r = Math.round(m);
    return { note: WP.midiToNote(r), midi: r, cents: Math.round((m - r) * 100) };
  };

  // ---------- keys ----------
  // Readable label for a KeyboardEvent.code ('KeyZ' -> 'Z').
  WP.keyLabel = function (code) {
    if (!code) return '';
    var m = /^Key([A-Z])$/.exec(code) || /^Digit(\d)$/.exec(code);
    if (m) return m[1];
    var map = { Escape: 'Esc', Backspace: 'Backspace', Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down',
      ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', Enter: 'Enter', Tab: 'Tab' };
    return map[code] || code;
  };
  // Action name for a code, or null.
  WP.actionFor = function (code) {
    var keys = WP.settings.keys || WP.DEFAULT_KEYS;
    for (var i = 0; i < WP.KEY_ACTIONS.length; i++) if (keys[WP.KEY_ACTIONS[i]] === code) return WP.KEY_ACTIONS[i];
    return null;
  };
  // Bind action to code. If another action had that code, the two swap so nothing is left unbound twice.
  WP.bindKey = function (action, code) {
    if (WP.KEY_ACTIONS.indexOf(action) < 0 || !code) return false;
    var keys = Object.assign({}, WP.settings.keys);
    var other = WP.actionFor(code);
    if (other && other !== action) keys[other] = keys[action];
    keys[action] = code;
    return WP.setSetting('keys', keys);
  };
  // Rebinding: the next key pressed (outside text fields) is bound to `action`. Esc cancels
  // (unless the action being bound is 'stop'). cb(code|null) when done.
  var capture = null;
  WP.captureKey = function (action, cb) { capture = { action: action, cb: cb || null }; WP.emit('capture', { action: action }); };
  WP.cancelCapture = function () { if (capture) { var c = capture; capture = null; if (c.cb) c.cb(null); WP.emit('capture', null); } };
  WP.capturing = function () { return capture ? capture.action : null; };

  function isTextField(el) {
    if (!el || el === root.document || el === root.document.body) return false;
    if (el.isContentEditable) return true;
    var tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      return ['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image'].indexOf(type) < 0;
    }
    return false;
  }
  WP.isTextField = isTextField;

  // Codes currently held that were forwarded to the performer (so keyup is only forwarded for those).
  var held = {};
  // Live audio start: the first performing key starts the AudioContext (a key press is a user gesture);
  // keys pressed while it starts are replayed in order once it is running.
  var startChain = null;
  function forward(kind, code, ev) {
    var P = WP.perform; if (!P) return;
    var go = function () {
      // Latency stats (performance.now() timebase): the performer measures its first send for this key.
      P.lastKeyStamp = ev ? ev.timeStamp : null;
      try { if (kind === 'down') P.keyDown(code); else P.keyUp(code); }
      finally { P.lastKeyStamp = null; }
    };
    var V = WP.voice;
    if (!startChain && V && !V.started && typeof V.start === 'function' && kind === 'down' && !WP.test) {
      var action = WP.actionFor(code);
      if (action === 'next' || action === 'vib') {
        startChain = Promise.resolve().then(function () { return V.start(); }).catch(function (e) {
          if (root.console) console.error('audio start failed', e);
        });
        startChain.then(function () { startChain = null; });
      }
    }
    if (startChain) { startChain = startChain.then(go); return; }
    go();
  }
  WP.forwardKey = forward;

  function onKeyDown(e) {
    var tf = isTextField(e.target);
    if (tf) {
      // Enter (single-line fields, or Ctrl/Cmd+Enter anywhere) and Esc leave the editor.
      var tag = (e.target.tagName || '').toUpperCase();
      if (e.key === 'Escape' || (e.key === 'Enter' && (tag === 'INPUT' || e.ctrlKey || e.metaKey))) {
        if (e.target.blur) setTimeout(function () { e.target.blur(); }, 0);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (capture) {
      e.preventDefault();
      var c = capture;
      if (e.code === 'Escape' && c.action !== 'stop') { WP.cancelCapture(); return; }
      capture = null;
      WP.bindKey(c.action, e.code);
      if (c.cb) c.cb(e.code);
      WP.emit('capture', null);
      return;
    }
    var action = WP.actionFor(e.code);
    if (!action) return;
    e.preventDefault();
    if (e.repeat || held[e.code]) return;
    held[e.code] = true;
    forward('down', e.code, e);
  }
  function onKeyUp(e) {
    if (!held[e.code]) return; // keydown happened in a text field or before the listener: ignore
    delete held[e.code];
    e.preventDefault();
    forward('up', e.code, e);
  }
  // Losing focus while holding Z/X would leave a note stuck: release everything held.
  function releaseAll() {
    for (var code in held) { delete held[code]; forward('up', code, null); }
  }
  WP.releaseAllKeys = releaseAll;
  if (root.addEventListener && root.document) {
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('keyup', onKeyUp);
    root.addEventListener('blur', releaseAll);
    root.document.addEventListener('visibilitychange', function () { if (root.document.hidden) releaseAll(); });
  }
})(typeof window !== 'undefined' ? window : globalThis);
