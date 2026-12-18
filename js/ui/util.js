// Windpipe UI helpers: namespace, high-DPI canvases, note maths fallbacks, song access.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};

  ui.clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  ui.lerp = function (a, b, t) { return a + (b - a) * t; };

  // Size a canvas to its CSS box times devicePixelRatio. Returns {ctx, w, h, dpr} in CSS pixels,
  // with the context already scaled so drawing code uses CSS pixels. Only resizes when needed.
  ui.fitCanvas = function (cv) {
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var r = cv.getBoundingClientRect();
    // Device pixels straight from the exact CSS box (rounding the CSS size first made the backing store up
    // to one device pixel too big at dpr 2, so the canvas was resampled and blurred).
    var pw = Math.max(1, Math.round(r.width * dpr)), ph = Math.max(1, Math.round(r.height * dpr));
    var w = pw / dpr, h = ph / dpr;
    var changed = false;
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; changed = true; }
    var ctx = cv._ctx || (cv._ctx = cv.getContext('2d'));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: w, h: h, dpr: dpr, changed: changed };
  };

  // ---- notes (use core's helpers when present, same semantics otherwise) ----
  var NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var BASE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  ui.parseNote = function (s) {
    // Returns a MIDI number or null. Accepts C4, F#3, Bb2, c#4, 'A 3', unicode sharps/flats.
    if (s == null) return null;
    s = String(s).trim().replace(/\u266f/g, '#').replace(/\u266d/g, 'b').replace(/\s+/g, '');
    var m = /^([A-Ga-g])(#{1,2}|b{1,2})?(-?\d)$/.exec(s);
    if (!m) return null;
    var n = BASE[m[1].toUpperCase()];
    if (m[2]) n += (m[2][0] === '#' ? 1 : -1) * m[2].length;
    var midi = n + (parseInt(m[3], 10) + 1) * 12;
    return midi >= 0 && midi <= 127 ? midi : null;
  };
  ui.noteToMidi = function (s) {
    var v = ui.parseNote(s);
    if (v == null && WP.noteToMidi) { try { v = WP.noteToMidi(s); } catch (e) { v = null; } }
    return (typeof v === 'number' && isFinite(v)) ? v : null;
  };
  ui.midiToNote = function (m) {
    m = Math.round(m);
    if (WP.midiToNote) { try { var r = WP.midiToNote(m); if (r) return r; } catch (e) { /* fall through */ } }
    return NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  };
  // Singable range (core's WP.NOTE_MIN..NOTE_MAX, C1..C6); notes outside it are invalid input.
  ui.noteMin = function () { return typeof WP.NOTE_MIN === 'number' ? WP.NOTE_MIN : 24; };
  ui.noteMax = function () { return typeof WP.NOTE_MAX === 'number' ? WP.NOTE_MAX : 84; };
  ui.noteInRange = function (s) {
    if (typeof WP.noteInRange === 'function') { try { return !!WP.noteInRange(s); } catch (e) { /* fall through */ } }
    var m = ui.noteToMidi(s); return m != null && m >= ui.noteMin() && m <= ui.noteMax();
  };
  ui.normNote = function (s) {
    var m = ui.noteToMidi(s);
    if (m == null || !ui.noteInRange(s)) return null;
    return ui.midiToNote(m);
  };
  ui.hzToMidi = function (hz) { return 69 + 12 * Math.log(hz / 440) / Math.LN2; };
  ui.isBlack = function (m) { var p = ((m % 12) + 12) % 12; return p === 1 || p === 3 || p === 6 || p === 8 || p === 10; };

  // ---- key names for display ----
  ui.keyLabel = function (code) {
    if (!code) return '-';
    if (/^Arrow/.test(code) || !WP.keyLabel) { /* use the table below */ } else {
      var core = WP.keyLabel(code); if (core && core !== code) return core;
    }
    var map = { Escape: 'Esc', Backspace: 'Backspace', Space: 'Space', ArrowUp: '\u2191', ArrowDown: '\u2193',
      ArrowLeft: '\u2190', ArrowRight: '\u2192', Enter: 'Enter', Tab: 'Tab', Home: 'Home', End: 'End',
      ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl',
      Semicolon: ';', Comma: ',', Period: '.', Slash: '/', Quote: "'", BracketLeft: '[', BracketRight: ']',
      Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`', PageUp: 'PgUp', PageDown: 'PgDn', Delete: 'Del' };
    if (map[code]) return map[code];
    var m = /^Key([A-Z])$/.exec(code); if (m) return m[1];
    m = /^Digit(\d)$/.exec(code); if (m) return m[1];
    m = /^Numpad(.+)$/.exec(code); if (m) return 'Num ' + m[1];
    return code;
  };
  ui.DEFAULT_KEYS = { next: 'KeyZ', vib: 'KeyX', back: 'Backspace', home: 'Home', stop: 'Escape' };
  ui.keys = function () {
    var k = (WP.settings && WP.settings.keys) || {};
    var out = {};
    for (var a in ui.DEFAULT_KEYS) out[a] = k[a] || ui.DEFAULT_KEYS[a];
    return out;
  };

  // True when the event target is a place where the user types text.
  ui.isField = function (el) {
    if (!el || !el.tagName) return false;
    var t = el.tagName;
    if (t === 'TEXTAREA' || t === 'SELECT') return true;
    if (t === 'INPUT') return !/^(checkbox|radio|button|submit|range|file|color)$/i.test(el.type || '');
    return !!el.isContentEditable;
  };

  // ---- song access (song model is dev-perform's; the UI edits it through these) ----
  ui.song = function () {
    return (WP.perform && WP.perform.song) || ui._song || null;
  };

  ui.blankWord = function (text, note) {
    return { text: text, ph: null, note: note || 'A3', glide: null, len: 1, vib: false, accent: false, brk: false };
  };

  // Lyrics text -> words [{text, display, brk}] (speech's splitter if present).
  ui.splitLyrics = function (text) {
    if (WP.speech && WP.speech.lyrics) { try { return WP.speech.lyrics(text) || []; } catch (e) { /* fallback */ } }
    var out = [];
    String(text || '').split(/\n|\//).forEach(function (line) {
      var parts = line.split(/\s+/).filter(Boolean);
      parts.forEach(function (p, i) {
        var clean = p.replace(/^[^\w']+|[^\w']+$/g, '');
        if (!clean) return;
        out.push({ text: clean.toLowerCase(), display: p, brk: false });
      });
      if (out.length) out[out.length - 1].brk = true;
    });
    if (out.length) out[out.length - 1].brk = false;
    return out;
  };

  // Words back to a lyric text (phrase breaks become line breaks).
  ui.songToLyrics = function (song) {
    if (!song || !song.words) return '';
    if (WP.song && WP.song.lyricsOf) return WP.song.lyricsOf(song);
    var lines = [], cur = [];
    song.words.forEach(function (w) {
      cur.push(w.display || w.text);
      if (w.brk) { lines.push(cur.join(' ')); cur = []; }
    });
    if (cur.length) lines.push(cur.join(' '));
    return lines.join('\n');
  };

  // Lyrics text -> new song keeping notes/options of unchanged words (WP.song's model when present).
  ui.songFromLyrics = function (text, old) {
    if (WP.song && WP.song.fromLyrics) return WP.song.fromLyrics(text, old);
    var words = ui.splitLyrics(text).map(function (w, i) {
      var o = old && old.words && old.words[i];
      var nw = ui.blankWord(w.display || w.text, (o && o.note) || 'A3'); nw.brk = !!w.brk; return nw;
    });
    return { version: 1, title: (old && old.title) || 'Untitled', tempo: (old && old.tempo) || 90, settings: {}, words: words };
  };
  // Text used for sound (punctuation stripped) of a word as typed.
  ui.soundText = function (text) {
    if (WP.song && WP.song.soundText) { try { return WP.song.soundText(text); } catch (e) { /* fallback */ } }
    return String(text || '').toLowerCase().replace(/[^a-z0-9' ]/g, '');
  };

  // Apply a song change. The performer emits 'song' itself (storage autosaves on it); a new song object
  // keeps the performer's place in the song where possible.
  ui.commitSong = function (song) {
    ui._song = song;
    var P = WP.perform;
    if (P && P.setSong) {
      if (song !== P.song) {
        var keepIndex = P.index;
        P.setSong(song);
        if (typeof keepIndex === 'number' && keepIndex > 0 && keepIndex <= song.words.length) P.index = keepIndex;
      } else {
        P.setSong(song);
      }
    } else if (WP.emit) {
      WP.emit('song', song);
    }
  };

  ui.el = function (tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
})();
