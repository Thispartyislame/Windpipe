/* Windpipe offline renderer (dev-voice): runs the same WP.dsp code as the worklet, in plain JS, for tests,
 * debug renders and Export WAV.
 *
 *   WP.voice.renderOffline(events, seconds, {rate=44100, seed=1, settings, meters=true, scope=false})
 *     -> {samples: Float32Array, rate, meters: [{t, frame, f0, rms, gain, vib, velum, diam, ctrl}]}
 *   events: voice events (contract) with t in sample frames from the start of the render, in the order they
 *   were sent (a {type:'cancel', from} drops the earlier-listed events with t >= from, as live).
 *   settings: object of sound settings applied at frame 0 before any event (default: WP.settings if present).
 *   meters are taken every 1/60 s (the same rate the worklet posts them); scope arrays only if opts.scope.
 */
(function () {
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var WP = root.WP = root.WP || {};
  WP.voice = WP.voice || {};
  var SOUND_KEYS = ['tenseness', 'breath', 'tractSize', 'vibRate', 'vibDepth', 'glide', 'volume', 'room'];

  WP.voice.renderOffline = function (events, seconds, opts) {
    opts = opts || {};
    var dsp = WP.dsp, rate = opts.rate || 44100, seed = opts.seed == null ? 1 : opts.seed;
    var st = dsp.create(rate, seed), i;
    var settings = opts.settings || WP.settings || null;
    if (settings) for (i = 0; i < SOUND_KEYS.length; i++) {
      var k = SOUND_KEYS[i];
      if (typeof settings[k] === 'number') dsp.event(st, { t: 0, type: 'set', key: k, value: settings[k] });
    }
    // Queued in list (= send) order, not sorted: the DSP keeps its queue in frame order itself (stable for equal
    // frames), and a 'cancel' must only drop events that were sent before it, exactly as in the worklet.
    var list = events || [];
    for (i = 0; i < list.length; i++) {
      var e = {}; for (var p in list[i]) e[p] = list[i][p];   // copy: the DSP tags queued events
      if (!(e.t >= 0)) e.t = 0;
      dsp.event(st, e);
    }
    var total = Math.max(0, Math.round(seconds * rate)), out = new Float32Array(total);
    var Q = 128, every = Math.round(rate / 60), nextMeter = every, meters = [], wantMeters = opts.meters !== false;
    for (var pos = 0; pos < total; pos += Q) {
      var n = Math.min(Q, total - pos);
      dsp.process(st, out.subarray(pos, pos + n), n);
      if (wantMeters && pos + n >= nextMeter) {
        nextMeter += every;
        var m = dsp.meter(st, {
          diam: new Float32Array(dsp.N), nose: new Float32Array(dsp.NOSE_N), scope: opts.scope ? new Float32Array(1024) : null, ctrl: {}
        });
        m.t = (pos + n) / rate;
        if (!opts.scope) delete m.scope;
        meters.push(m);
      }
    }
    return { samples: out, rate: rate, meters: meters };
  };
})();
