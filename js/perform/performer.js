// Performer: turns Z/X/Backspace/Home/Esc into voice events. Sink-agnostic: the live instance
// (WP.perform) sends to WP.voice.send with the audio clock; WP.makePerformer({sink, ...}) with explicit
// frames is used offline (WP.debug.render), so scripted renders run exactly the same logic as live play.
//
// Future events (the fade after a coda, delayed auto-vibrato) are kept in a small queue and only handed to
// the voice shortly before they are due (HORIZON), so a new key press can still cancel them. Offline uses
// the same horizon, so timing matches live.
(function (root) {
  'use strict';
  var WP = root.WP;

  var T = WP.PERFORM_TIMING = {
    HORIZON_MS: 12,      // events due within this window are sent (and can no longer be cancelled)
    TICK_MS: 4,          // live queue poll
    ATTACK_MS: 12,       // gain up from silence
    LEGATO_GAIN_MS: 10,  // gain re-assert on a legato word
    QUICK_CODA_MS: 60,   // Z pressed while holding: previous coda squeezed into this
    DIPH_REL_MS: 110,    // diphthong: move to the 2nd target on release
    VOWEL_FADE_MS: 110,  // word ending in a vowel/nasal/liquid: fade while holding the shape
    TAIL_MS: 60,         // word ending in a stop/fricative: keep gain up this long after the coda
    TAIL_FADE_MS: 60,
    AUTO_VIB_MS: 280,    // word marked vibrato: vibrato starts this long after the word
    ACCENT: 0.5,
    RELAX_MS: 250
  };

  function neutral() {
    var n = (WP.speech && WP.speech.NEUTRAL) || { tongueX: 0.5, tongueY: 0.5, lipOpen: 0.6, lipRound: 0.2, tipPlace: 0.5,
      tipClose: 0, backClose: 0, velum: 0, voice: 1, fric: 0, asp: 0 };
    return Object.assign({}, n);
  }
  function relaxCtrl() { var c = neutral(); c.voice = 0; c.fric = 0; c.asp = 0; return c; }

  function fallbackPlan(text, ph) {
    return { text: text, ph: ph || '', onset: [], nucleus: { seg: { ph: 'AH', ctrl: neutral(), dur: 150, burst: false }, seg2: null }, coda: [] };
  }

  var planCache = {};
  function planFor(word) {
    var text = WP.song ? WP.song.soundText(word.text) : word.text;
    var key = text + '|' + (word.ph || '');
    if (planCache[key]) return planCache[key];
    var p = null;
    try { if (WP.speech && WP.speech.plan) p = WP.speech.plan(text, word.ph || undefined); }
    catch (e) { if (root.console) console.error('plan failed for', word.text, e); }
    if (!p || !p.nucleus || !p.nucleus.seg) p = fallbackPlan(text, word.ph);
    p.onset = p.onset || []; p.coda = p.coda || [];
    planCache[key] = p;
    return p;
  }
  function clearPlanCache() { planCache = {}; }

  function segOut(s, dur) {
    return { ctrl: Object.assign({}, s.ctrl), dur: dur == null ? s.dur : dur, ph: s.ph, burst: !!s.burst };
  }
  function phType(seg) {
    var P = WP.speech && WP.speech.PHONEMES;
    var e = P && seg.ph && P[String(seg.ph).replace(/\d/g, '')];
    if (e && e.type) return e.type;
    if (seg.burst) return 'stop';
    var c = seg.ctrl || {};
    if ((c.fric || 0) > 0.2 || (c.voice == null ? 1 : c.voice) < 0.5) return 'fric';
    return 'approx';
  }
  function sumDur(segs) { var d = 0; for (var i = 0; i < segs.length; i++) d += segs[i].dur || 0; return d; }

  // opts: {sink(ev), now() -> frame, rate() -> Hz, live: bool, emit: bool}
  WP.makePerformer = function (opts) {
    var P = {
      song: null, index: 0, current: -1,
      phase: 'idle',          // 'idle' | 'hold' (Z held, vowel sustaining) | 'release' (coda/fade)
      stats: { keyToSendMs: null, aheadMs: null, count: 0 }
    };
    var live = !!opts.live, doEmit = opts.emit !== false;
    var queue = [], qseq = 0, lastSentT = 0, timer = null;
    var held = { next: false, vib: false };
    var vibOn = false, pitchHz = 0, soundingUntil = 0, holdStart = 0, holdSegs = [], curWord = null, curPlan = null;

    function rate() { return opts.rate(); }
    function ms2f(ms) { return Math.round(ms * rate() / 1000); }
    function emit(name, data) { if (doEmit) WP.emit(name, data); }

    function send(ev) {
      if (ev.t > lastSentT) lastSentT = ev.t;
      if (ev.type === 'vib') {
        vibOn = ev.on;
        if (ev._auto) emit('perform', { type: 'vib', on: ev.on, index: P.current, auto: true });
      }
      if (ev._auto != null) delete ev._auto;
      opts.sink(ev);
    }
    function push(ev, tag) { queue.push({ ev: ev, tag: tag || null, n: qseq++ }); if (live) arm(); }
    // Cancels queued events with this tag. Events of that tag already handed to the voice but still in
    // the future (within HORIZON of F) cannot be recalled; they are returned so the caller can override them.
    var sentFuture = [];
    function cancel(tag, F) {
      queue = queue.filter(function (q) { return q.tag !== tag; });
      var late = sentFuture.filter(function (q) { return q.tag === tag && q.ev.t > F; });
      sentFuture = sentFuture.filter(function (q) { return q.tag !== tag && q.ev.t > F; });
      return late;
    }
    function flush(upTo) {
      if (!queue.length) return;
      queue.sort(function (a, b) { return a.ev.t - b.ev.t || a.n - b.n; });
      while (queue.length && queue[0].ev.t <= upTo) {
        var q = queue.shift();
        if (q.tag) sentFuture.push({ ev: Object.assign({}, q.ev), tag: q.tag });
        send(q.ev);
      }
      if (live) arm();
    }
    function arm() {
      if (timer || !queue.length) return;
      timer = setInterval(function () {
        flush(opts.now() + ms2f(T.HORIZON_MS));
        if (!queue.length) { clearInterval(timer); timer = null; }
      }, T.TICK_MS);
    }
    // Normalises the frame of a key event: flush what is due, never schedule before something already sent.
    function frameOf(frame) {
      var F = frame == null ? opts.now() : Math.round(frame);
      flush(F + ms2f(T.HORIZON_MS));
      return F;
    }

    function actionOf(code) {
      if (WP.KEY_ACTIONS.indexOf(code) >= 0) return code;
      return WP.actionFor(code);
    }

    function words() { return (P.song && P.song.words) || []; }
    function wordEvent() {
      var w = words();
      emit('word', { index: P.current, word: w[P.current] || null, next: P.index, nextWord: w[P.index] || null });
    }

    function startNext(F) {
      var w = words();
      if (!w.length) return false;
      if (P.index >= w.length) {
        if (WP.settings.loop) P.index = 0; else return false;
      }
      var word = w[P.index], plan = planFor(word);
      var legato = P.phase === 'hold' || (P.phase === 'release' && F < soundingUntil);
      var late = cancel('word', F);
      var segs = [], leadMs = 0;
      if (P.phase === 'hold' && curPlan) {
        // Z pressed again before release: squeeze the previous word's coda in front of this one.
        var cd = sumDur(curPlan.coda);
        if (cd > 0) {
          var k = Math.min(1, T.QUICK_CODA_MS / cd);
          curPlan.coda.forEach(function (s) { segs.push(segOut(s, Math.round(s.dur * k))); });
          leadMs = sumDur(segs);
        }
        emit('perform', { type: 'end', index: P.current });
      }
      plan.onset.forEach(function (s) { segs.push(segOut(s)); });
      segs.push(segOut(plan.nucleus.seg));
      var hz = WP.noteToHz(word.note) || WP.noteToHz(WP.song ? WP.song.DEFAULT_NOTE : 'A3');
      var glideMs = word.glide != null ? word.glide : WP.settings.glide;
      var Lf = F + ms2f(leadMs);
      if (legato) {
        send({ t: F, type: 'gain', value: 1, ms: T.LEGATO_GAIN_MS });
        send({ t: Lf, type: 'pitch', hz: hz, glide: glideMs });
      } else {
        send({ t: F, type: 'pitch', hz: hz, glide: 0 });
        send({ t: F, type: 'gain', value: 1, ms: T.ATTACK_MS });
      }
      send({ t: F, type: 'seq', segs: segs });
      if (word.accent) send({ t: Lf, type: 'accent', amount: T.ACCENT });
      if (vibOn !== held.vib) send({ t: F, type: 'vib', on: held.vib });
      // A fade (or auto-vibrato) of the previous word that was already sent for just after F: undo it.
      late.forEach(function (q) {
        if (q.ev.type === 'gain') send({ t: q.ev.t + 1, type: 'gain', value: 1, ms: T.LEGATO_GAIN_MS });
        if (q.ev.type === 'vib' && q.ev.on !== held.vib) send({ t: q.ev.t + 1, type: 'vib', on: held.vib });
      });
      if (word.vib && !held.vib) push({ t: F + ms2f(T.AUTO_VIB_MS), type: 'vib', on: true, _auto: true }, 'word');
      pitchHz = hz; holdStart = F; holdSegs = segs; curWord = word; curPlan = plan;
      P.phase = 'hold'; P.current = P.index; P.index++;
      soundingUntil = Infinity;
      emit('perform', { type: 'start', index: P.current, legato: legato });
      wordEvent();
      return true;
    }

    function release(F) {
      var plan = curPlan; if (!plan) { P.phase = 'idle'; return; }
      cancel('word', F);
      var segs = [];
      var n2 = plan.nucleus.seg2;
      if (n2) segs.push(segOut(n2, T.DIPH_REL_MS));
      var gainAt, fadeMs;
      var last = plan.coda.length ? plan.coda[plan.coda.length - 1] : (n2 || plan.nucleus.seg);
      var type = phType(last);
      plan.coda.forEach(function (s) { segs.push(segOut(s)); });
      var body = sumDur(segs);
      if (type === 'vowel' || type === 'diph' || type === 'nasal' || type === 'approx') {
        // Sustained voiced ending: hold the final shape while the gain fades, then relax.
        segs.push(segOut(last, T.VOWEL_FADE_MS));
        gainAt = F + ms2f(body); fadeMs = T.VOWEL_FADE_MS;
      } else {
        // Stop/fricative ending: release into the relaxed tract with gain still up so the burst or hiss is heard.
        gainAt = F + ms2f(body + T.TAIL_MS); fadeMs = T.TAIL_FADE_MS;
      }
      segs.push({ ctrl: relaxCtrl(), dur: T.RELAX_MS, ph: '', burst: false });
      send({ t: F, type: 'seq', segs: segs });
      push({ t: gainAt, type: 'gain', value: 0, ms: fadeMs }, 'word');
      soundingUntil = gainAt + ms2f(fadeMs);
      holdStart = F; holdSegs = segs;
      P.phase = 'release';
      emit('perform', { type: 'end', index: P.current });
    }

    function stop(F) {
      queue = []; sentFuture = [];
      send({ t: F, type: 'stop' });
      vibOn = false; held.next = false; held.vib = false;
      P.phase = 'idle'; soundingUntil = 0; curPlan = null; curWord = null; holdSegs = [];
      emit('perform', { type: 'stop', index: P.current });
    }

    P.setSong = function (song, o) {
      o = o || {};
      if (song !== P.song) { P.index = 0; P.current = -1; }
      P.song = song;
      var n = words().length;
      if (P.index > n) P.index = n;
      if (P.current >= n) P.current = -1;
      if (o.applySettings && song && song.settings) {
        for (var k in song.settings) if (k !== 'keys') WP.setSetting(k, song.settings[k]);
      }
      if (o.applySettings && song && song.tempo) WP.setSetting('tempo', song.tempo);
      if (doEmit && o.silent !== true) { WP.emit('song', song); wordEvent(); }
      return P;
    };

    P.keyDown = function (code, frame) {
      var a = actionOf(code); if (!a) return false;
      var F = frameOf(frame);
      switch (a) {
        case 'next':
          held.next = true;
          if (!startNext(F)) {
            held.next = false;
            if (P.phase === 'hold') release(F); // end of song while a stuck note holds
            return false;
          }
          return true;
        case 'vib':
          held.vib = true;
          queue =queue.filter(function (q) { return !(q.ev.type === 'vib'); });
          send({ t: F, type: 'vib', on: true });
          emit('perform', { type: 'vib', on: true, index: P.current });
          return true;
        case 'back':
          P.index = Math.max(0, P.index - 1);
          P.current = P.index - 1;
          wordEvent();
          return true;
        case 'home':
          P.index = 0; P.current = -1;
          wordEvent();
          return true;
        case 'stop':
          stop(F);
          return true;
      }
      return false;
    };

    P.keyUp = function (code, frame) {
      var a = actionOf(code); if (!a) return false;
      var F = frameOf(frame);
      if (a === 'next') {
        if (!held.next) return false;
        held.next = false;
        if (P.phase === 'hold') release(F);
        return true;
      }
      if (a === 'vib') {
        if (!held.vib) return false;
        held.vib = false;
        // A word marked vibrato keeps it while it is held.
        if (P.phase === 'hold' && curWord && curWord.vib && F - holdStart >= ms2f(T.AUTO_VIB_MS)) return true;
        send({ t: F, type: 'vib', on: false });
        emit('perform', { type: 'vib', on: false, index: P.current });
        return true;
      }
      return false;
    };

    // Stop and forget everything (used when the clock changes or a render starts).
    P.reset = function () {
      queue = []; sentFuture = []; held.next = held.vib = false; vibOn = false; P.phase = 'idle'; soundingUntil = 0;
      curPlan = null; curWord = null; lastSentT = 0; holdSegs = [];
      if (timer) { clearInterval(timer); timer = null; }
    };
    // Send everything still queued (offline: at the end of the script).
    P.flushAll = function () { flush(Infinity); };
    P.pending = function () { return queue.map(function (q) { return Object.assign({ tag: q.tag }, q.ev); }); };

    // Settings that affect sound as 'set' events (the live engine forwards 'settings' itself; offline
    // renders send them at t=0 from WP.debug).
    var sentSettings = {};
    function syncSettings(F, force) {
      WP.SOUND_SETTINGS.forEach(function (k) {
        var v = WP.settings[k];
        if (force || sentSettings[k] !== v) { sentSettings[k] = v; send({ t: F, type: 'set', key: k, value: v }); }
      });
    }
    P.syncSettings = function (frame, force) { syncSettings(frame == null ? frameOf(null) : frame, force); };
    P.forgetSettings = function () { sentSettings = {}; };

    P.state = function (frame) {
      var w = words();
      var now = frame == null ? opts.now() : frame;
      var ph = null;
      if (P.phase !== 'idle' && holdSegs.length) {
        var el = (now - holdStart) * 1000 / rate(), acc = 0;
        ph = holdSegs[holdSegs.length - 1].ph;
        for (var i = 0; i < holdSegs.length; i++) { acc += holdSegs[i].dur; if (el < acc) { ph = holdSegs[i].ph; break; } }
        if (P.phase === 'release' && now >= soundingUntil) ph = null;
      }
      var cur = w[P.current] || null, nx = w[P.index] || null;
      return {
        index: P.index, current: P.current, words: w.length,
        phase: P.phase === 'release' && now >= soundingUntil ? 'idle' : P.phase,
        word: cur ? cur.text : null, note: cur ? cur.note : null, nextWord: nx ? nx.text : null,
        phoneme: ph ? String(ph).replace(/\d/g, '') : null,
        hz: pitchHz, vib: vibOn, zHeld: held.next, xHeld: held.vib,
        frame: now, rate: rate(), pending: queue.length,
        ph: curPlan ? curPlan.ph : null
      };
    };

    P._send = send; // for tests
    return P;
  };

  // ---------- live instance ----------
  function liveRate() { var V = WP.voice; return (V && V.rate) || 48000; }
  var clockLive = false;
  function liveNow() {
    var V = WP.voice;
    if (V && V.started) return V.now();
    var pn = root.performance && root.performance.now ? root.performance.now() : Date.now();
    return Math.round(pn * liveRate() / 1000);
  }
  function liveSink(ev) {
    var V = WP.voice;
    var P = WP.perform;
    if (P && P.lastKeyStamp != null && root.performance) {
      P.stats.keyToSendMs = root.performance.now() - P.lastKeyStamp;
      P.lastKeyStamp = null;
      P.stats.count++;
      if (V && V.started) P.stats.aheadMs = (ev.t - V.now()) * 1000 / liveRate();
    }
    if (V && V.started && typeof V.send === 'function') V.send(ev);
  }
  var perf = WP.makePerformer({ sink: liveSink, now: liveNow, rate: liveRate, live: true, emit: true });
  // When the audio clock appears (voice started) frames jump: drop any timing state from the old clock.
  var baseKeyDown = perf.keyDown;
  function checkClock() {
    var on = !!(WP.voice && WP.voice.started);
    if (on !== clockLive) { clockLive = on; perf.reset(); perf.forgetSettings(); }
  }
  perf.keyDown = function (code, frame) { checkClock(); return baseKeyDown(code, frame); };
  var baseKeyUp = perf.keyUp;
  perf.keyUp = function (code, frame) { checkClock(); return baseKeyUp(code, frame); };
  WP.perform = perf;
  WP.perform.clearPlanCache = clearPlanCache;
  WP.perform.planFor = planFor;
})(typeof window !== 'undefined' ? window : globalThis);
