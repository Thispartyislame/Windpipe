/* Windpipe audio engine (dev-voice): AudioContext + voice node, event sending, meters.
 *
 *   WP.voice.start(opts?) -> Promise (call synchronously inside a user gesture handler: the context is created and
 *                            resume()d before any await, which iOS needs). opts.seed (default 1), opts.modes,
 *                            opts.bufferSize (see V.start). Safe to call twice. Tries in order:
 *                              'worklet-data'  AudioWorklet module from a data: URL (works from file://)
 *                              'worklet-blob'  the same source from a Blob URL
 *                              'script'        ScriptProcessorNode running the same WP.dsp on the main thread
 *                                              (for pages whose CSP blocks worklet modules, e.g. app file viewers)
 *                            One AudioContext is shared by all attempts; failed nodes are disconnected first.
 *   WP.voice.mode         -> the mode that started, null before start
 *   WP.voice.startErrors  -> [{mode, error}] for the attempts that failed (diagnostics)
 *   WP.voice.bufferSize   -> ScriptProcessor buffer in 'script' mode (doubles, up to 2048, if callbacks keep stalling)
 *   WP.voice.resume()     -> Promise; resumes a suspended/interrupted context (call from a gesture)
 *   WP.voice.started      -> true once the voice node is running
 *   WP.voice.rate         -> context sample rate (44100 before start)
 *   WP.voice.now()        -> current context frame (Math.round(currentTime * rate)); 0 before start
 *   WP.voice.send(ev)     -> sends a voice event; fills ev.t = now() + LOOKAHEAD (128 frames) if t is missing.
 *                            Before start: 'set' events are remembered (latest per key) and applied at start;
 *                            every other event is dropped (stale notes must not burst out when audio starts).
 *   WP.voice.sendMany(list) -> same for a list, in one message
 *   WP.voice.onMeter(fn)  -> fn(meter) ~60/s; returns an unsubscribe function. Also WP.emit('meter', m).
 *   WP.voice.lastMeter    -> most recent meter or null
 *   WP.voice.ctx, .node   -> the AudioContext and the AudioWorkletNode or ScriptProcessorNode (null before start)
 *   WP.voice.out          -> GainNode (unity) between the voice node and the destination; tap it for analysis/recording
 *   WP.voice.lates()      -> script mode: number of buffers delivered after their playback time (dropouts); 0 otherwise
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

  function ctxNow() { return V.ctx ? Math.round(V.ctx.currentTime * V.ctx.sampleRate) : 0; }
  function noPost() {}
  var nowFn = ctxNow, post = noPost;
  V.mode = null;
  V.bufferSize = 0;
  V.out = null;
  V.startErrors = [];
  V.now = function () { return nowFn(); };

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
    post({ type: 'ev', ev: stamp(ev) });
  };

  V.sendMany = function (list) {
    if (!list || !list.length) return;
    if (!V.started) { for (var i = 0; i < list.length; i++) V.send(list[i]); return; }
    for (var j = 0; j < list.length; j++) { stamp(list[j]); if (list[j].type === 'set') lastSent[list[j].key] = list[j].value; }
    post({ type: 'evs', list: list });
  };

  V.onMeter = function (fn) {
    listeners.push(fn);
    return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
  };

  function onMessage(e) {
    var d = e.data;
    if (!d || d.type !== 'meter') return;
    var m = d.m;
    // recycle the buffers of the meter two behind (the latest and the one before stay valid for listeners)
    meterRing.push(m);
    if (meterRing.length > 2) {
      var old = meterRing.shift(), tr = [];
      if (old.diam && old.diam.buffer && old.diam.byteLength) tr.push(old.diam.buffer);
      if (old.nose && old.nose.buffer && old.nose.byteLength) tr.push(old.nose.buffer);
      if (old.scope && old.scope.buffer && old.scope.byteLength) tr.push(old.scope.buffer);
      if (tr.length === 3 && V.node) {
        try { post({ type: 'recycle', diam: old.diam, nose: old.nose, scope: old.scope }, tr); } catch (e) { /* ignore */ }
      }
    }
    deliverMeter(m);
  }

  function deliverMeter(m) {
    V.lastMeter = m;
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

  // ---------------- start: worklet (data: URL) -> worklet (Blob URL) -> ScriptProcessor on the main thread --------
  var MODES = ['worklet-data', 'worklet-blob', 'script'];
  var ADD_MODULE_TIMEOUT = 4000;   // ms; a CSP-blocked addModule normally rejects at once, this guards a hang

  function withTimeout(p, ms, what) {
    return new Promise(function (resolve, reject) {
      var done = false, tm = setTimeout(function () { if (!done) { done = true; reject(new Error(what + ' timed out')); } }, ms);
      p.then(function (v) { if (!done) { done = true; clearTimeout(tm); resolve(v); } },
        function (e) { if (!done) { done = true; clearTimeout(tm); reject(e); } });
    });
  }

  function tryWorklet(ctx, mode, seed) {
    if (!ctx.audioWorklet || typeof root.AudioWorkletNode !== 'function') return Promise.reject(new Error('AudioWorklet is not available'));
    var url, blobUrl = null;
    try {
      if (mode === 'worklet-data') url = WP.voiceWorklet.url();
      else {
        if (typeof Blob !== 'function' || !root.URL || !URL.createObjectURL) throw new Error('Blob URLs are not available');
        url = blobUrl = URL.createObjectURL(new Blob([WP.voiceWorklet.source()], { type: 'text/javascript' }));
      }
    } catch (e) { return Promise.reject(e); }
    function revoke() { if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (e) { /* ignore */ } blobUrl = null; } }
    return withTimeout(Promise.resolve().then(function () { return ctx.audioWorklet.addModule(url); }), ADD_MODULE_TIMEOUT, 'addModule')
      .then(function () {
        revoke();
        var node = new root.AudioWorkletNode(ctx, WP.voiceWorklet.NAME, {
          numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
          processorOptions: { seed: seed }
        });
        try {
          node.port.onmessage = onMessage;
          node.connect(outNode(ctx));
        } catch (e) { try { node.port.onmessage = null; node.disconnect(); } catch (e2) { /* ignore */ } throw e; }
        V.node = node; V.mode = mode;
        post = function (msg, tr) { node.port.postMessage(msg, tr); };
        nowFn = ctxNow;
      }, function (e) { revoke(); throw e; });
  }

  // ---- ScriptProcessor fallback: the same WP.dsp on the main thread ----
  // now() = frames already rendered + time since that callback (clamped below one more buffer), so key presses
  // keep their relative timing instead of snapping to buffer edges; every event lands in the next buffer.
  var sp = null;   // {st, buf, B, end, at, acc, per, ring, ri, late, lateT}
  function scriptNow() {
    if (!sp) return 0;
    var el = sp.at ? (perfNow() - sp.at) * V.rate / 1000 : 0;
    if (!(el > 0)) el = 0;
    if (el > sp.B - 1) el = sp.B - 1;
    return sp.end + Math.floor(el);
  }
  function perfNow() { return (root.performance && performance.now) ? performance.now() : Date.now(); }

  // 1024 frames (~21-23 ms): in Chromium with the full UI drawing on the same thread, 512 dropped a 128-frame
  // quantum now and then (1 in 3 test runs); 1024 stayed clean. Grows to 2048 if buffers keep arriving late.
  function defaultBuffer() { return 1024; }

  function makeScriptNode(ctx, B) {
    var node = ctx.createScriptProcessor ? ctx.createScriptProcessor(B, 1, 1) : ctx.createJavaScriptNode(B, 1, 1);
    node.onaudioprocess = scriptProcess;
    node.connect(outNode(ctx));
    return node;
  }

  function scriptProcess(e) {
    var s = sp;
    if (!s) return;
    var outBuf = e.outputBuffer, n = outBuf.length, ch0 = outBuf.getChannelData(0);
    var t = perfNow();
    // late-callback watchdog: a buffer handed over after its playback time was due (or, without playbackTime, a gap
    // of more than three buffers) means the main thread stalled long enough to drop out
    var pt = e.playbackTime, late = (typeof pt === 'number' && pt > 0) ? pt < V.ctx.currentTime : (s.at && t - s.at > 3000 * n / V.rate);
    if (late) {
      s.lates++;
      if (t - s.lateT > 5000) s.late = 0;
      s.late++; s.lateT = t;
      if (s.late >= 3 && s.B < 2048) s.grow = true;
    }
    if (n > s.buf.length) s.buf = new Float32Array(n);
    var buf = n === s.buf.length ? s.buf : s.buf.subarray(0, n);
    WP.dsp.process(s.st, buf, n);
    ch0.set(buf);
    for (var c = 1; c < outBuf.numberOfChannels; c++) outBuf.getChannelData(c).set(buf);
    s.end = s.st.frame; s.at = t;
    s.acc += n;
    if (s.acc >= s.per) {
      s.acc -= s.per; if (s.acc > s.per) s.acc = 0;
      var m = WP.dsp.meter(s.st, s.ring[s.ri]);
      s.ri = (s.ri + 1) % s.ring.length;
      deliverMeter(m);
    }
    if (s.grow) { s.grow = false; growScript(); }
  }

  function growScript() {
    var ctx = V.ctx;
    if (!sp || !ctx || V.mode !== 'script') return;
    var old = V.node, B = sp.B * 2;
    try {
      var node = makeScriptNode(ctx, B);
      sp.B = B; sp.late = 0;
      V.node = node; V.bufferSize = B;
      if (old) { old.onaudioprocess = null; try { old.disconnect(); } catch (e) { /* ignore */ } }
    } catch (e) { /* keep the old node */ }
  }

  // JIT warm-up for script mode: the first ~40 voiced buffers run in the JS engine's lower tiers at 10-20x the
  // steady-state cost (measured in Chromium: ~35 ms per 1024 frames instead of ~1.5 ms), which would make the first
  // sung note drop out on the main thread. Render a voiced throwaway note on a scratch state: a short synchronous
  // burst at start, then small slices on timers so the page never blocks for long. The live state is untouched.
  var warm = null;
  function warmUp(rate) {
    var d = WP.dsp, st = d.create(rate, 7), out = new Float32Array(256), left = Math.round(rate * 1.5);
    d.event(st, { t: 0, type: 'pitch', hz: 180, glide: 0 });
    d.event(st, { t: 0, type: 'seq', segs: [{ ctrl: d.NEUTRAL, dur: 200 }, { ctrl: { tongueX: 0.9, tongueY: 0.2, fric: 0.5, tipClose: 0.8 }, dur: 200 }] });
    d.event(st, { t: 0, type: 'gain', value: 1, ms: 10 });
    d.event(st, { t: 0, type: 'set', key: 'room', value: 0.3 });
    var token = warm = {};
    function slice(budget) {
      if (warm !== token) return;
      var t0 = perfNow();
      while (left > 0 && perfNow() - t0 < budget) { d.process(st, out, 256); left -= 256; }
      if (left > 0) setTimeout(function () { slice(4); }, 0); else warm = null;
    }
    slice(60);
  }

  function startScript(ctx, seed, B) {
    if (!ctx.createScriptProcessor && !ctx.createJavaScriptNode) return Promise.reject(new Error('ScriptProcessorNode is not available'));
    try { warmUp(ctx.sampleRate); } catch (e) { /* warm-up is optional */ }
    var st = WP.dsp.create(ctx.sampleRate, seed);
    var ring = [];
    for (var i = 0; i < 3; i++) ring.push({ diam: new Float32Array(WP.dsp.N), nose: new Float32Array(WP.dsp.NOSE_N), scope: new Float32Array(1024), ctrl: {} });
    sp = { st: st, buf: new Float32Array(B), B: B, lates: 0, end: 0, at: 0, acc: 0, per: ctx.sampleRate / 60, ring: ring, ri: 0, late: 0, lateT: 0, grow: false };
    try {
      V.node = makeScriptNode(ctx, B);   // kept on V.node: WebKit collects an unreferenced ScriptProcessor
    } catch (e) { sp = null; return Promise.reject(e); }
    V.mode = 'script'; V.bufferSize = B;
    post = function (msg) {
      if (!sp) return;
      if (msg.type === 'ev') WP.dsp.event(sp.st, msg.ev);
      else if (msg.type === 'evs') for (var j = 0; j < msg.list.length; j++) WP.dsp.event(sp.st, msg.list[j]);
      else if (msg.type === 'meterRate') sp.per = V.rate / Math.max(1, msg.hz);
      // 'recycle' is not needed: the three meter objects rotate (the newest two stay intact)
    };
    nowFn = scriptNow;
    return Promise.resolve();
  }

  // stable output node (voice node -> V.out -> destination), so a buffer change in script mode or a tap (analyser,
  // recorder) does not need to know which node is current
  function outNode(ctx) {
    if (!V.out || V.out.context !== ctx) { V.out = ctx.createGain(); V.out.connect(ctx.destination); }
    return V.out;
  }

  function teardown() {
    var node = V.node;
    if (node) {
      try { if (node.port) node.port.onmessage = null; } catch (e) { /* ignore */ }
      try { node.onaudioprocess = null; } catch (e) { /* ignore */ }
      try { node.disconnect(); } catch (e) { /* ignore */ }
    }
    V.node = null; sp = null; warm = null; post = noPost; nowFn = ctxNow; V.mode = null; meterRing = [];
  }

  // iOS: play one silent sample inside the gesture (older WebKit only unlocks output this way) and ask for the
  // 'playback' audio session so the ringer/silent switch does not mute the voice (Safari 16.4+; ignored elsewhere).
  function unlockIOS(ctx) {
    try {
      var nav = root.navigator;
      if (nav && nav.audioSession && nav.audioSession.type !== 'playback') nav.audioSession.type = 'playback';
    } catch (e) { /* ignore */ }
    try {
      var b = ctx.createBuffer(1, 1, ctx.sampleRate), src = ctx.createBufferSource();
      src.buffer = b; src.connect(ctx.destination);
      if (src.start) src.start(0); else if (src.noteOn) src.noteOn(0);
    } catch (e) { /* ignore */ }
  }

  V.lates = function () { return sp ? sp.lates : 0; };

  V.resume = function () {
    var ctx = V.ctx;
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return Promise.resolve();
    try { var p = ctx.resume(); return (p && p.then) ? p.catch(function () {}) : Promise.resolve(); } catch (e) { return Promise.resolve(); }
  };

  /* opts: seed (1), modes (list to try, default MODES; e.g. ['script'] to force the fallback), bufferSize (script
   * mode; default 1024). Everything up to ctx.resume() runs synchronously, so call
   * start() directly inside the gesture handler (iOS only lets a context start inside the gesture). */
  V.start = function (opts) {
    if (startPromise) return startPromise;
    opts = opts || {};
    var seed = opts.seed == null ? 1 : opts.seed;
    var modes = (opts.modes && opts.modes.length) ? opts.modes.slice() : MODES.slice();
    var AC = root.AudioContext || root.webkitAudioContext;
    V.startErrors = []; lastSent = {};
    if (!AC) { setState('failed'); return Promise.reject(new Error('Web Audio is not available in this browser')); }
    var ctx;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) {
      try { ctx = new AC(); } catch (e2) { setState('failed'); return Promise.reject(e2); }
    }
    // inside the gesture, before any await
    try { var rp = ctx.resume && ctx.resume(); if (rp && rp.catch) rp.catch(function () {}); } catch (e) { /* ignore */ }
    unlockIOS(ctx);
    V.ctx = ctx; V.rate = ctx.sampleRate;
    ctx.onstatechange = function () { if (V.ctx === ctx) setState(ctx.state); };

    function attempt(i) {
      if (i >= modes.length) {
        var msg = V.startErrors.map(function (x) { return x.mode + ': ' + x.error; }).join('; ');
        return Promise.reject(new Error('audio start failed (' + (msg || 'no modes') + ')'));
      }
      var mode = modes[i];
      var p = mode === 'script' ? startScript(ctx, seed, opts.bufferSize || defaultBuffer())
        : (mode === 'worklet-data' || mode === 'worklet-blob') ? tryWorklet(ctx, mode, seed)
          : Promise.reject(new Error('unknown mode'));
      return p.catch(function (err) {
        V.startErrors.push({ mode: mode, error: (err && err.name ? err.name + ': ' : '') + ((err && err.message) || String(err)) });
        teardown();
        if (ctx.state === 'closed') throw err;
        return attempt(i + 1);
      });
    }

    startPromise = attempt(0).then(function () {
      V.started = true;
      // settings: current WP.settings first, then anything set() before start
      if (WP.settings) pushSettings(WP.settings);
      var pend = [];
      for (var k in pendingSets) pend.push({ type: 'set', key: k, value: pendingSets[k] });
      pendingSets = {};
      if (pend.length) V.sendMany(pend);
      if (typeof WP.on === 'function') WP.on('settings', pushSettings);
      setState(ctx.state);
      return ctx.state === 'running' ? null : V.resume();
    }).then(function () { setState(ctx.state); return V; }, function (err) {
      // clean slate so the next start() (e.g. on the next click) builds everything again
      startPromise = null; V.started = false;
      teardown();
      V.ctx = null;
      if (typeof WP.off === 'function') WP.off('settings', pushSettings);
      ctx.onstatechange = null;
      if (V.out) { try { V.out.disconnect(); } catch (e) { /* ignore */ } V.out = null; }
      try { var c = ctx.close(); if (c && c.catch) c.catch(function () {}); } catch (e) { /* ignore */ }
      setState('failed');
      throw err;
    });
    return startPromise;
  };
})();
