// Storage: autosave the song to localStorage, load it on boot (or the starter song), export/import .json.
(function (root) {
  'use strict';
  var WP = root.WP;
  var KEY = 'windpipe.song';

  // The song as saved: current sound settings and tempo folded in.
  function snapshot(song) {
    song = song || (WP.perform && WP.perform.song);
    if (!song) return null;
    var s = WP.clone(song);
    s.version = 1;
    s.tempo = WP.settings.tempo;
    s.settings = {};
    WP.SOUND_SETTINGS.concat(['glide']).forEach(function (k) { s.settings[k] = WP.settings[k]; });
    return s;
  }

  function save(song) {
    var s = snapshot(song);
    return s ? WP.store.set(KEY, s) : false;
  }

  // Returns the saved song (validated) or null.
  function load() {
    var raw = WP.store.get(KEY);
    if (!raw) return null;
    var r = WP.song.validate(raw);
    return r.ok ? r.song : null;
  }

  var saveTimer = null;
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveTimer = null; save(); }, 300);
  }
  WP.on('song', scheduleSave);
  WP.on('settings', scheduleSave);
  if (root.addEventListener) root.addEventListener('beforeunload', function () { if (saveTimer) { clearTimeout(saveTimer); save(); } });

  function fileName(song) {
    var t = (song && song.title || 'song').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'song';
    return t + '.windpipe.json';
  }

  // Downloads the current song as a .json file. Returns the JSON text.
  function exportJson(song) {
    var s = snapshot(song);
    var text = JSON.stringify(s, null, 2);
    if (root.document && root.Blob && root.URL) {
      var url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      var a = document.createElement('a');
      a.href = url; a.download = fileName(s);
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }
    return text;
  }

  // Imports a File/Blob or JSON text. Resolves {ok:true, song} (now the current song, settings applied)
  // or {ok:false, error} (current song untouched).
  function importJson(src) {
    var read = typeof src === 'string' ? Promise.resolve(src)
      : src && typeof src.text === 'function' ? src.text()
      : Promise.reject(new Error('Nothing to import.'));
    return read.then(function (text) {
      if (text.length > 5e6) return { ok: false, error: 'File is too large to be a song.' };
      var r = WP.song.validate(text);
      if (!r.ok) return r;
      WP.preview && WP.preview.stop();
      WP.perform.keyDown('stop');
      WP.perform.setSong(r.song, { applySettings: true });
      save();
      return r;
    }, function (e) { return { ok: false, error: 'Could not read file: ' + (e && e.message || e) }; });
  }

  // Boot: saved song or the starter song (before the UI boots, so it can read WP.perform.song).
  (function boot() {
    var saved = load();
    WP.perform.setSong(saved || WP.song.starter(), { applySettings: !!saved, silent: true });
  })();

  WP.storage = { save: save, load: load, exportJson: exportJson, importJson: importJson, snapshot: snapshot, KEY: KEY };
})(typeof window !== 'undefined' ? window : globalThis);
