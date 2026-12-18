// Test hooks (WP.debug). render(song, script) runs the same performer logic offline with scripted key
// frames and renders through WP.voice.renderOffline, then measures with WP.analyze.
(function (root) {
  'use strict';
  var WP = root.WP;
  var debugSeed = WP.test ? 1 : WP.seedValue;

  // Builds the voice event list for a song + key script using a fresh offline performer.
  // script: [{t: seconds, key: code or action name, down: bool}]. Returns {events, seconds}.
  function events(song, script, o) {
    o = o || {};
    var rate = o.rate || 44100;
    var r = WP.song.validate(song);
    if (!r.ok) throw new Error('render: bad song: ' + r.error);
    var out = [], cancels = 0;
    // The sink applies {type:'cancel'} itself (drops the events sent earlier for frames >= from), exactly
    // what the worklet does with its queue, so the event list handed to the offline renderer is the one
    // that plays live, and does not depend on the renderer sorting events by frame.
    var P = WP.makePerformer({
      sink: function (ev) {
        if (ev.type === 'cancel') { out = out.filter(function (e) { return e.t < ev.from; }); cancels++; return; }
        out.push(ev);
      },
      now: function () { return 0; },
      rate: function () { return rate; },
      emit: false
    });
    P.setSong(r.song, { silent: true });
    if (o.from) P.index = o.from;
    // Sound settings: current settings, overridden by the song's own.
    var set = {};
    WP.SOUND_SETTINGS.forEach(function (k) { set[k] = WP.settings[k]; });
    for (var k in r.song.settings) if (WP.SOUND_SETTINGS.indexOf(k) >= 0) set[k] = r.song.settings[k];
    for (k in set) P._send({ t: 0, type: 'set', key: k, value: set[k] });
    var glideSaved = WP.settings.glide;
    if (r.song.settings.glide != null) WP.settings.glide = r.song.settings.glide;
    var steps = (script || []).slice().sort(function (a, b) { return a.t - b.t; });
    var last = 0;
    try {
      steps.forEach(function (s) {
        var f = Math.round(s.t * rate);
        if (s.down) P.keyDown(s.key, f); else P.keyUp(s.key, f);
        last = Math.max(last, s.t);
      });
    } finally { WP.settings.glide = glideSaved; }
    out.sort(function (a, b) { return a.t - b.t; }); // stable: same-frame events keep send order
    var endT = out.length ? out[out.length - 1].t / rate : 0;
    return { events: out, cancels: cancels, seconds: o.seconds || Math.max(last, endT) + (o.tail == null ? 0.6 : o.tail), rate: rate };
  }

  function render(song, script, o) {
    o = o || {};
    var e = events(song, script, o);
    if (!WP.voice || !WP.voice.renderOffline) throw new Error('render: WP.voice.renderOffline missing');
    var res = WP.voice.renderOffline(e.events, e.seconds, { rate: e.rate, seed: o.seed == null ? debugSeed : o.seed });
    var finish = function (res) {
      var s = res.samples, rate = res.rate || e.rate, A = WP.analyze || {};
      return {
        samples: s, rate: rate,
        f0: A.f0 ? A.f0(s, rate) : [],
        rms: A.rms ? A.rms(s, rate) : [],
        formants: A.formants ? A.formants(s, rate) : [],
        frameMs: 10, events: e.events, seconds: e.seconds
      };
    };
    return res && typeof res.then === 'function' ? res.then(finish) : finish(res);
  }

  WP.debug = {
    seed: function (n) { debugSeed = (Number(n) || 0) >>> 0; WP.seed(debugSeed); return debugSeed; },
    key: function (code, down) {
      if (WP.KEY_ACTIONS.indexOf(code) >= 0) code = WP.settings.keys[code];
      return down === false ? WP.perform.keyUp(code) : WP.perform.keyDown(code);
    },
    events: events,
    render: render,
    state: function () {
      var s = WP.perform.state();
      var V = WP.voice;
      s.audio = !!(V && V.started);
      s.latency = WP.perform.stats;
      var m = lastMeter;
      if (m && m.ctrl) s.ctrl = m.ctrl;
      if (m && m.f0) s.f0 = m.f0;
      s.preview = WP.preview ? WP.preview.playing() : false;
      s.settings = WP.settings;
      return JSON.parse(JSON.stringify(s));
    },
    shot: function () {
      if (WP.ui && WP.ui.shot) return Promise.resolve(WP.ui.shot());
      return Promise.reject(new Error('WP.ui.shot missing'));
    }
  };
  // Keep the last meter so state() can report articulators.
  var lastMeter = null;
  WP.on('meter', function (m) { lastMeter = m; });
})(typeof window !== 'undefined' ? window : globalThis);
