/* Windpipe worklet source builder (dev-voice).
 * The AudioWorklet module is assembled as a string: the self-contained DSP factory plus a processor class, and
 * loaded from a data:text/javascript URL (Chrome refuses addModule() of a file:// path, and Blob URLs fail on a
 * file:// page whose origin is null; data: URLs work).
 *
 *   WP.voiceWorklet.source()  -> module source string
 *   WP.voiceWorklet.url()     -> 'data:text/javascript;base64,...'
 *   WP.voiceWorklet.NAME      -> processor name 'wp-voice'
 *
 * Messages to the processor (port): {type:'ev', ev} or {type:'evs', list:[ev...]} (voice events, t in context
 * frames), {type:'meterRate', hz}, {type:'recycle', diam, nose, scope} (meter buffers handed back by the engine for
 * reuse, so the audio thread does not allocate three arrays per meter). From the processor: {type:'meter', m:{diam, nose, velum, f0, rms, scope,
 * ctrl, gain, vib, frame}} about 60 times a second, {type:'ready', frame}.
 */
(function () {
  var root = (typeof window !== 'undefined') ? window : globalThis;
  var WP = root.WP = root.WP || {};
  var NAME = 'wp-voice';

  function processorSource() {
    // Runs inside AudioWorkletGlobalScope. `dsp`, `sampleRate`, `currentFrame` are globals there.
    class WPVoiceProcessor extends AudioWorkletProcessor {
      constructor(options) {
        super();
        var po = (options && options.processorOptions) || {};
        this.st = dsp.create(sampleRate, po.seed == null ? 1 : po.seed);
        this.synced = false;
        this.every = Math.max(1, Math.round(sampleRate / 60 / 128));
        this.count = 0;
        this.pool = [];   // free {diam, nose, scope, ctrl} meter objects (buffers come back from the engine)
        var self = this;
        this.port.onmessage = function (e) {
          var d = e.data;
          if (!d) return;
          if (d.type === 'ev') dsp.event(self.st, d.ev);
          else if (d.type === 'evs') for (var i = 0; i < d.list.length; i++) dsp.event(self.st, d.list[i]);
          else if (d.type === 'recycle') {
            if (self.pool.length < 8 && d.diam && d.diam.length === dsp.N && d.nose && d.nose.length === dsp.NOSE_N && d.scope && d.scope.length === 1024)
              self.pool.push({ diam: d.diam, nose: d.nose, scope: d.scope, ctrl: {} });
          }
          else if (d.type === 'meterRate') self.every = Math.max(1, Math.round(sampleRate / Math.max(1, d.hz) / 128));
        };
      }
      process(inputs, outputs) {
        var out = outputs[0], ch0 = out[0];
        if (!ch0) return true;
        // keep the DSP clock on the context clock so event frames line up
        if (!this.synced) { this.st.frame = currentFrame; this.synced = true; this.port.postMessage({ type: 'ready', frame: currentFrame }); }
        else if (this.st.frame !== currentFrame) this.st.frame = currentFrame;
        dsp.process(this.st, ch0, ch0.length);
        for (var c = 1; c < out.length; c++) out[c].set(ch0);
        if (++this.count >= this.every) {
          this.count = 0;
          var m = dsp.meter(this.st, this.pool.length ? this.pool.pop() :
            { diam: new Float32Array(dsp.N), nose: new Float32Array(dsp.NOSE_N), scope: new Float32Array(1024), ctrl: {} });
          this.port.postMessage({ type: 'meter', m: m }, [m.diam.buffer, m.nose.buffer, m.scope.buffer]);
        }
        return true;
      }
    }
    registerProcessor('wp-voice', WPVoiceProcessor);
  }

  function source() {
    if (!WP.dspFactory) throw new Error('WP.dspFactory missing: load js/voice/dsp.js first');
    return '"use strict";\nvar dsp = (' + WP.dspFactory.toString() + ')();\n(' + processorSource.toString() + ')();\n';
  }

  function url() {
    var src = source();
    // UTF-8 safe base64
    var b64 = typeof btoa === 'function' ? btoa(unescape(encodeURIComponent(src))) : Buffer.from(src, 'utf8').toString('base64');
    return 'data:text/javascript;base64,' + b64;
  }

  WP.voiceWorklet = { source: source, url: url, NAME: NAME };
})();
