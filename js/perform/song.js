// Song model: normalise/validate song JSON, build a song from lyrics (keeping the notes and options of
// unchanged words), and the default starter song.
(function (root) {
  'use strict';
  var WP = root.WP;

  var DEFAULT_NOTE = 'A3';

  // Split lyrics into [{text, display, brk}] using dev-speech, or a simple fallback if it is missing.
  function splitLyrics(text) {
    if (WP.speech && typeof WP.speech.lyrics === 'function') return WP.speech.lyrics(String(text || ''));
    var out = [];
    String(text || '').split(/\n|\//).forEach(function (line) {
      var parts = line.split(/\s+/).filter(Boolean);
      parts.forEach(function (p, i) {
        var clean = p.replace(/[^A-Za-z0-9']/g, '').replace(/^'+|'+$/g, '');
        if (!clean) return;
        out.push({ text: clean.toLowerCase(), display: p, brk: false });
      });
      if (out.length) out[out.length - 1].brk = true;
    });
    if (out.length) out[out.length - 1].brk = false;
    return out;
  }

  // The text used for sound (punctuation stripped), from a word's stored text (as typed).
  function soundText(text) {
    var w = splitLyrics(text);
    return w.length ? w.map(function (x) { return x.text; }).join(' ') : String(text || '');
  }

  function num(v, lo, hi) { v = Number(v); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null; }

  // Clean one word object; returns null if it has no usable text.
  function normWord(w, prevNote) {
    if (!w || typeof w !== 'object') return null;
    var text = typeof w.text === 'string' ? w.text.trim() : '';
    if (!text) return null;
    var ph = typeof w.ph === 'string' && w.ph.trim() ? w.ph.trim().toUpperCase().replace(/\s+/g, ' ') : null;
    // Invalid notes and notes outside the singable range (WP.NOTE_MIN..MAX, C1..C6) are rejected: the word
    // takes the previous word's note.
    var note = WP.normNote(w.note) || prevNote || DEFAULT_NOTE;
    var glide = w.glide == null || w.glide === '' ? null : num(w.glide, 0, 2000);
    var len = num(w.len, 0.125, 64); if (len == null) len = 1;
    return { text: text, ph: ph, note: note, glide: glide, len: len, vib: !!w.vib, accent: !!w.accent, brk: !!w.brk };
  }

  // Validate and clean a song object (from JSON). Returns {ok:true, song} or {ok:false, error}.
  function validate(obj) {
    if (typeof obj === 'string') {
      try { obj = JSON.parse(obj); } catch (e) { return { ok: false, error: 'Not valid JSON: ' + e.message }; }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'Not a Windpipe song (expected an object).' };
    if (obj.version != null && Number(obj.version) > 1) return { ok: false, error: 'Song is from a newer version (' + obj.version + ').' };
    // Accept a bare lyrics string as words (older/hand-made files).
    var words = obj.words;
    if (typeof words === 'string') words = splitLyrics(words).map(function (w) { return { text: w.display, brk: w.brk }; });
    if (!Array.isArray(words)) return { ok: false, error: 'Song has no "words" list.' };
    var out = [], prev = null;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (typeof w === 'string') w = { text: w };
      var n = normWord(w, prev);
      if (n) { out.push(n); prev = n.note; }
    }
    if (!out.length) return { ok: false, error: 'Song has no words.' };
    var settings = {};
    if (obj.settings && typeof obj.settings === 'object') {
      for (var k in obj.settings) {
        if (k === 'keys') continue; // key bindings are personal, not part of a song
        var v = WP.cleanSetting(k, obj.settings[k]);
        if (v !== undefined) settings[k] = v;
      }
    }
    var tempo = num(obj.tempo, 40, 240);
    return { ok: true, song: {
      version: 1,
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 200) : 'Untitled',
      tempo: tempo == null ? (settings.tempo || WP.settings.tempo) : tempo,
      settings: settings,
      words: out
    } };
  }

  function lyricsOf(song) {
    var s = '';
    (song && song.words || []).forEach(function (w, i, a) {
      // A syllable ending in '-' ("Dai-") joins the next one with no space, so the box reads "Dai-sy".
      s += w.text + (i === a.length - 1 ? '' : w.brk ? '\n' : /-$/.test(w.text) ? '' : ' ');
    });
    return s;
  }

  function key(t) { return soundText(t).toLowerCase(); }

  // Build a song from lyrics. Words that match the old song (by an in-order alignment of their sound text)
  // keep their note, phonemes and options; new words take the note of the word before them.
  function fromLyrics(text, oldSong) {
    var items = splitLyrics(text);
    var old = (oldSong && oldSong.words) || [];
    var a = old.map(function (w) { return key(w.text); }), b = items.map(function (w) { return w.text.toLowerCase(); });
    // LCS table
    var n = a.length, m = b.length, L = [];
    for (var i = 0; i <= n; i++) { L.push(new Int32Array(m + 1)); }
    for (i = n - 1; i >= 0; i--) for (var j = m - 1; j >= 0; j--) {
      L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
    var match = new Array(m); i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { match[j] = i; i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) i++;
      else j++;
    }
    // Unmatched new words sitting where an unmatched old word was (a typo fix) keep that word's note.
    var words = [], prevNote = null, lastOld = -1;
    for (j = 0; j < m; j++) {
      var it = items[j], w;
      if (match[j] != null) {
        w = Object.assign({}, old[match[j]]);
        lastOld = match[j];
      } else {
        var nextOld = n;
        for (var k = j + 1; k < m; k++) if (match[k] != null) { nextOld = match[k]; break; }
        var src = (lastOld + 1 < nextOld && lastOld + 1 < n) ? old[lastOld + 1] : null;
        if (src) { w = { note: src.note, len: src.len, vib: src.vib, glide: src.glide }; lastOld++; }
        else w = { note: prevNote || (old.length ? old[old.length - 1].note : DEFAULT_NOTE) };
        w.ph = null;
      }
      w.text = it.display || it.text;
      w.brk = !!it.brk;
      w = normWord(w, prevNote);
      if (w) { words.push(w); prevNote = w.note; }
    }
    return {
      version: 1,
      title: (oldSong && oldSong.title) || 'Untitled',
      tempo: (oldSong && oldSong.tempo) || WP.settings.tempo,
      settings: (oldSong && WP.clone(oldSong.settings)) || {},
      words: words
    };
  }

  // Default song: original words, a simple A-minor melody in E3..E4 (comfortable for the default voice).
  // [display text, note, beats, vibrato, accent]
  var STARTER = [
    ['oh', 'A3', 1, 0, 1], ['my', 'C4', 1], ['voice', 'E4', 2], ['is', 'D4', 0.5], ['made', 'C4', 0.5],
    ['of', 'B3', 1], ['air', 'A3', 3, 1, 0, 1],
    ['every', 'C4', 1], ['word', 'D4', 1], ['I', 'E4', 1], ['hold', 'E4', 2], ['is', 'D4', 0.5],
    ['here', 'B3', 3.5, 1, 0, 1],
    ['press', 'A3', 1, 0, 1], ['the', 'A3', 0.5], ['key', 'C4', 1.5], ['and', 'B3', 0.5], ['sing', 'A3', 1.5],
    ['along', 'E3', 3, 1, 0, 1],
    ["that's", 'A3', 1], ['the', 'A3', 0.5], ['way', 'C4', 1.5], ['I', 'B3', 1], ['sing', 'G3', 1],
    ['this', 'B3', 1], ['song', 'A3', 4, 1]
  ];
  function starter() {
    return {
      version: 1, title: 'Made of Air', tempo: 90, settings: {},
      words: STARTER.map(function (r) {
        return { text: r[0], ph: null, note: r[1], glide: null, len: r[2], vib: !!r[3], accent: !!r[4], brk: !!r[5] };
      })
    };
  }

  // Seconds a word lasts in preview at the song's tempo.
  function wordSeconds(song, w) { return (w.len || 1) * 60 / ((song && song.tempo) || WP.settings.tempo || 90); }

  WP.song = {
    DEFAULT_NOTE: DEFAULT_NOTE,
    validate: validate,
    normWord: normWord,
    fromLyrics: fromLyrics,
    lyricsOf: lyricsOf,
    soundText: soundText,
    starter: starter,
    wordSeconds: wordSeconds,
    // Call after editing WP.perform.song in place (notes, options): emits 'song' (autosave listens).
    changed: function () { if (WP.perform) WP.emit('song', WP.perform.song); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
