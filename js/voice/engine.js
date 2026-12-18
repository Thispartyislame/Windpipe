/* Windpipe audio engine (dev-voice): AudioContext + worklet node, event sending, meters.
 *
 *   WP.voice.start(opts?) -> Promise (call from a user gesture). opts.seed (default 1). Safe to call twice.
 *   WP.voice.started      -> true once the worklet is running
 *   WP.voice.rate         -> context sample rate (44100 before start)
 *   WP.voice.now()        -> current context frame (Math.round(currentTime * rate)); 0 before start
 *   WP.voice.send(ev)     -> sends a voice event; fills ev.t = now() + LOOKAHEAD (128 frames) if t is missing.
 *                            Before start: 'set' events are remembered (latest per key) and applied at start;
 *                            every other event is dropped (stale notes must not burst out when audio starts).
 *   WP.voice.sendMany(list) -> same for a list, in one message
 *   WP.voice.onMeter(fn)  -> fn(meter) ~60/s; returns an unsubscribe function. Also WP.emit('meter', m).
 *   WP.voice.lastMeter    -> most recent meter or null
 *   WP.voice.ctx, .node   -> the AudioContext and AudioWorkletNode (null before start)
 *   WP.voice.LOOKAHEAD    -> 128 frames
 *   WP.voice.state        -> last AudioContext state: 'idle' (not started), 'running', 'suspended', 'interrupted',
 *                            'closed' or 'failed'. Every change is emitted as WP.emit('audio', {state}). While the
 *                            context is not running (autoplay block, OS interruption, tab suspended), the next
 *                            pointerdown/keydown/touchend anywhere tries ctx.resume(). If start fails the context is
 *                            closed and start() can simply be called again.
 * At start the engine sends the sound settings from WP.settings (if present) and, if WP.on exists, forwards
 * later 'settings' events as 'set' events, so the knobs work without the performer doing it.
 */
(function () {
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var WP = root.WP = root.WP || {};
  var V = WP.voice = WP.voice || {};
  var SOUND_KEYS = ['tenseness', 'breath', 'tractSize', 'vibRate', 'vibDepth', 'glide', 'volume', 'room'];
  var listeners = [], pendingSets = {}, startPromise = null, lastSent = {};
  var meterRing = [];   // meters whose buffers go back to the worklet once two newer ones have arrived
  var gestureOn = false, GESTURES = ['pointerdown', 'keydown', 'touchend'];

  V.started = false;
  V.rate = 44100;
  V.ctx = null;
  V.node = null;
  V.lastMeter = null;
  V.state = 'idle';

  function setState(s) {
    if (s === V.state) return;
    V.state = s;
    if (typeof WP.emit === 'function') { try { WP.emit('audio', { state: s }); } catch (e) { if (root.console) console.error(e); } }
    watchGestures(s !== 'running' && s !== 'closed' && s !== 'failed' && s !== 'idle');
  }

  function onGesture() {
    var ctx = V.ctx;
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return;
    try { var p = ctx.resume(); if (p && p.catch) p.catch(function () {}); } catch (e) { /* retried on the next gesture */ }
  }

  function watchGestures(on) {
    if (on === gestureOn || typeof root.addEventListener !== 'function') return;
    gestureOn = on;
    for (var i = 0; i < GESTURES.length; i++) {
      if (on) root.addEventListener(GESTURES[i], onGesture, true);
      else root.removeEventListener(GESTURES[i], onGesture, true);
    }
  }
  V.LOOKAHEAD = 128;

  V.now = function () {
    return V.ctx ? Math.round(V.ctx.currentTime * V.ctx.sampleRate) : 0;
  };

  function stamp(ev) {
    if (ev.t == null || !(ev.t === ev.t)) ev.t = V.now() + V.LOOKAHEAD;
    return ev;
  }

  V.send = function (ev) {
    if (!ev || typeof ev.type !== 'string') return;
    if (!V.started) {
      if (ev.type === 'set') pendingSets[ev.key] = ev.value;
      return;
    }
    if (ev.type === 'set') lastSent[ev.key] = ev.value;
    V.node.port.postMessage({ type: 'ev', ev: stamp(ev) });
  };

  V.sendMany = function (list) {
    if (!list || !list.length) return;
    if (!V.started) { for (var i = 0; i < list.length; i++) V.send(list[i]); return; }
    for (var j = 0; j < list.length; j++) { stamp(list[j]); if (list[j].type === 'set') lastSent[list[j].key] = list[j].value; }
    V.node.port.postMessage({ type: 'evs', list: list });
  };

  V.onMeter = function (fn) {
    listeners.push(fn);
    return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
  };

  function onMessage(e) {
    var d = e.data;
    if (!d || d.type !== 'meter') return;
    var m = d.m;
    V.lastMeter = m;
    // recycle the buffers of the meter two behind (the latest and the one before stay valid for listeners)
    meterRing.push(m);
    if (meterRing.length > 2) {
      var old = meterRing.shift(), tr = [];
      if (old.diam && old.diam.buffer && old.diam.byteLength) tr.push(old.diam.buffer);
      if (old.nose && old.nose.buffer && old.nose.byteLength) tr.push(old.nose.buffer);
      if (old.scope && old.scope.buffer && old.scope.byteLength) tr.push(old.scope.buffer);
      if (tr.length === 3 && V.node) {
        try { V.node.port.postMessage({ type: 'recycle', diam: old.diam, nose: old.nose, scope: old.scope }, tr); } catch (e) { /* ignore */ }
      }
    }
    for (var i = 0; i < listeners.length; i++) { try { listeners[i](m); } catch (err) { if (root.console) console.error(err); } }
    if (typeof WP.emit === 'function') WP.emit('meter', m);
  }

  function pushSettings(s) {
    if (!s || !V.started) return;
    var list = [];
    for (var i = 0; i < SOUND_KEYS.length; i++) {
      var k = SOUND_KEYS[i];
      if (typeof s[k] === 'number' && lastSent[k] !== s[k]) list.push({ type: 'set', key: k, value: s[k] });
    }
    if (list.length) V.sendMany(list);
  }

  V.start = function (opts) {
    if (startPromise) return startPromise;
    opts = opts || {};
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) { setState('failed'); return Promise.reject(new Error('Web Audio is not available in this browser')); }
    var ctx;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) {
      try { ctx = new AC(); } catch (e2) { setState('failed'); return Promise.reject(e2); }
    }
    if (!ctx.audioWorklet) {
      try { ctx.close(); } catch (e) { /* ignore */ }
      setState('failed');
      return Promise.reject(new Error('AudioWorklet is not available in this browser'));
    }
    V.ctx = ctx; V.rate = ctx.sampleRate;
    ctx.onstatechange = function () { if (V.ctx === ctx) setState(ctx.state); };
    startPromise = ctx.audioWorklet.addModule(WP.voiceWorklet.url()).then(function () {
      var node = new AudioWorkletNode(ctx, WP.voiceWorklet.NAME, {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: { seed: opts.seed == null ? 1 : opts.seed }
      });
      node.port.onmessage = onMessage;
      node.connect(ctx.destination);
      V.node = node;
      V.started = true;
      // settings: current WP.settings first, then anything set() before start
      if (WP.settings) pushSettings(WP.settings);
      var pend = [];
      for (var k in pendingSets) pend.push({ type: 'set', key: k, value: pendingSets[k] });
      pendingSets = {};
      if (pend.length) V.sendMany(pend);
      if (typeof WP.on === 'function') WP.on('settings', pushSettings);
      setState(ctx.state);
      return ctx.state === 'running' ? null : ctx.resume();
    }).then(function () { setState(ctx.state); return V; }, function (err) {
      // clean slate so the next start() (e.g. on the next click) builds everything again
      startPromise = null; V.started = false;
      if (V.node) { try { V.node.disconnect(); } catch (e) { /* ignore */ } }
      V.node = null; V.ctx = null; meterRing = [];
      if (typeof WP.off === 'function') WP.off('settings', pushSettings);
      ctx.onstatechange = null;
      try { var c = ctx.close(); if (c && c.catch) c.catch(function () {}); } catch (e) { /* ignore */ }
      setState('failed');
      throw err;
    });
    return startPromise;
  };
})();
