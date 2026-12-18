// Preview: plays the song by itself through the same performer, each word held for its length hint at
// the song tempo (Z down at the beat, Z up a little before the next word; longer gap at phrase breaks).
(function (root) {
  'use strict';
  var WP = root.WP;

  // Key script for a song: [{t: seconds, key: code, down}] (same shape as WP.debug.render scripts).
  function script(song, o) {
    o = o || {};
    var words = (song && song.words) || [];
    var from = o.from || 0, to = o.to == null ? words.length : Math.min(words.length, o.to);
    var tempo = o.tempo || (song && song.tempo) || WP.settings.tempo || 90;
    var beat = 60 / tempo, t = o.start || 0, out = [];
    var key = (WP.settings.keys && WP.settings.keys.next) || 'KeyZ';
    for (var i = from; i < to; i++) {
      var w = words[i], dur = (w.len || 1) * beat;
      var gap = w.brk || i === to - 1 ? Math.min(0.35, 0.4 * dur) : Math.min(0.1, 0.25 * dur);
      out.push({ t: +t.toFixed(4), key: key, down: true });
      out.push({ t: +(t + Math.max(0.06, dur - gap)).toFixed(4), key: key, down: false });
      t += dur;
    }
    return out;
  }

  var timer = null, items = null, pos = 0, startFrame = 0, savedIndex = 0, stopping = false, driving = 0;
  // Runs fn as the preview's own key presses (the performer does not treat them as the player's).
  function drive(fn) { driving++; try { return fn(); } finally { driving--; } }
  var LOOKAHEAD_MS = 60, LEAD_MS = 80;

  function rate() { return (WP.voice && WP.voice.rate) || 48000; }
  function now() {
    var V = WP.voice;
    if (V && V.started) return V.now();
    return Math.round((root.performance ? root.performance.now() : Date.now()) * rate() / 1000);
  }

  function tick() {
    var P = WP.perform, horizon = now() + Math.round(LOOKAHEAD_MS * rate() / 1000);
    while (items && pos < items.length) {
      var it = items[pos], f = startFrame + Math.round(it.t * rate());
      if (f > horizon) break;
      drive(function () { if (it.down) P.keyDown(it.key, f); else P.keyUp(it.key, f); });
      pos++;
    }
    if (items && pos >= items.length) {
      // let the last word's release finish before calling it done
      var endF = startFrame + Math.round((items[items.length - 1].t + 0.5) * rate());
      if (now() >= endF) finish(false);
    }
  }

  function finish(silence) {
    if (!items) return;
    if (timer) { clearInterval(timer); timer = null; }
    items = null;
    var P = WP.perform;
    if (silence) { stopping = true; drive(function () { P.keyDown('stop'); }); stopping = false; }
    P.index = savedIndex; P.current = -1;
    WP.emit('word', { index: -1, word: null, next: P.index, nextWord: (P.song && P.song.words[P.index]) || null });
    WP.emit('preview', { playing: false });
  }

  function play(o) {
    o = o || {};
    var P = WP.perform;
    if (!P.song || !P.song.words.length) return Promise.resolve(false);
    stop();
    var V = WP.voice;
    var ready = V && !V.started && typeof V.start === 'function' && !WP.test ? V.start() : Promise.resolve();
    return Promise.resolve(ready).then(function () {
      drive(function () { P.keyDown('stop'); });
      savedIndex = P.index;
      var from = o.from || 0;
      P.index = from;
      items = script(P.song, { from: from, to: o.to });
      pos = 0;
      startFrame = now() + Math.round(LEAD_MS * rate() / 1000);
      timer = setInterval(tick, 15);
      tick();
      WP.emit('preview', { playing: true });
      return true;
    });
  }

  function stop() { if (items) finish(true); }

  // Esc (or anything else stopping the performer) also stops the preview. (Player keys during the preview
  // are routed through WP.preview.stop() first by the live performer, see performer.js.)
  WP.on('perform', function (e) { if (e && e.type === 'stop' && items && !stopping) finish(false); });

  WP.preview = {
    play: play, stop: stop, script: script,
    playing: function () { return !!items; },
    driving: function () { return driving > 0; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
