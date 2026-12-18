// Performer: turns Z/X/Backspace/Home/Esc into voice events. Sink-agnostic: the live instance
// (WP.perform) sends to WP.voice.send with the audio clock; WP.makePerformer({sink, ...}) with explicit
// frames is used offline (WP.debug.render), so scripted renders run exactly the same logic as live play.
//
// Future events (the fade after a coda, delayed auto-vibrato) go to the voice straight away with their real
// frames. When a new key action supersedes them, the performer first sends {type:'cancel', from: F+1}
// (contract), which drops every queued event after the key's frame, then the new events. Nothing waits on
// the main thread, so fades land exactly on time. Offline the sink applies cancel to its own event list.
(function (root) {
  'use strict';
  var WP = root.WP;

  var T = WP.PERFORM_TIMING = {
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

  // opts: {sink(ev), now() -> frame, rate() -> Hz, emit: bool}
  WP.makePerformer = function (opts) {
    var P = {
      song: null, index: 0, current: -1,
      phase: 'idle',          // 'idle' | 'hold' (Z held, vowel sustaining) | 'release' (coda/fade)
      stats: { keyToSendMs: null, aheadMs: null, count: 0 }
    };
    var doEmit = opts.emit !== false;
    var held = { next: false, vib: false };
    var pitchHz = 0, soundingUntil = 0, holdStart = 0, holdSegs = [], curWord = null, curPlan = null;
    var relCoda = 0;          // ms into the release seq where the coda segs start
    var autoAt = null;        // frame of the current word's auto-vibrato (null if none / cancelled)
    // Every event sent, as far as the performer needs to remember it: vib events (to know the vibrato state
    // at a frame) and anything in the future (for cancel and pending()). Pruned as time passes.
    var log = [], maxT = -Infinity;

    function rate() { return opts.rate(); }
    function ms2f(ms) { return Math.round(ms * rate() / 1000); }
    function emit(name, data) { if (doEmit) WP.emit(name, data); }

    function send(ev) {
      if (ev.type === 'vib' && ev._auto) emit('perform', { type: 'vib', on: ev.on, index: P.current, auto: true, t: ev.t });
      if (ev._auto != null) delete ev._auto;
      if (ev.type !== 'cancel' && ev.type !== 'set') {
        if (ev.t > maxT) maxT = ev.t;
        log.push({ t: ev.t, type: ev.type, on: ev.on, value: ev.value });
      }
      opts.sink(ev);
    }
    // Drops what is no longer needed: past events except the last vib before F.
    function prune(F) {
      var lastVib = -1;
      for (var i = 0; i < log.length; i++) if (log[i].type === 'vib' && log[i].t <= F) lastVib = i;
      log = log.filter(function (e, i) { return e.t > F || i === lastVib; });
    }
    // Vibrato state the voice will have at frame F (from the events sent so far).
    function vibAt(F) {
      var on = false, bt = -Infinity;
      for (var i = 0; i < log.length; i++) if (log[i].type === 'vib' && log[i].t <= F && log[i].t >= bt) { bt = log[i].t; on = log[i].on; }
      return on;
    }
    // Takes back everything sent for after frame F. Returns the cancelled entries.
    function cancelAfter(F) {
      prune(F);
      if (!(maxT > F)) return [];
      var gone = log.filter(function (e) { return e.t > F; });
      log = log.filter(function (e) { return e.t <= F; });
      maxT = F;
      if (autoAt != null && autoAt > F) autoAt = null;
      send({ t: F, type: 'cancel', from: F + 1 });
      return gone;
    }
    function frameOf(frame) { return frame == null ? opts.now() : Math.round(frame); }

    function actionOf(code) {
      if (WP.KEY_ACTIONS.indexOf(code) >= 0) return code;
      return WP.actionFor(code);
    }

    function words() { return (P.song && P.song.words) || []; }
    function wordEvent() {
      var w = words();
      emit('word', { index: P.current, word: w[P.current] || null, next: P.index, nextWord: w[P.index] || null });
    }

    // Note -> Hz, kept inside the singable range.
    function noteHz(note) {
      var m = WP.noteToMidi(note);
      if (m == null) m = WP.noteToMidi(WP.song ? WP.song.DEFAULT_NOTE : 'A3');
      return WP.midiToHz(WP.clamp(m, WP.NOTE_MIN, WP.NOTE_MAX));
    }

    // Coda segs of the word being released that have not finished by frame F (the one in progress keeps
    // only its remaining time).
    function unplayedCoda(F) {
      if (!curPlan || !curPlan.coda.length) return [];
      var el = (F - holdStart) * 1000 / rate(), acc = relCoda, out = [];
      curPlan.coda.forEach(function (s) {
        var end = acc + (s.dur || 0);
        if (end > el) out.push(segOut(s, Math.round(Math.min(s.dur || 0, end - el))));
        acc = end;
      });
      return out;
    }

    function startNext(F) {
      var w = words();
      if (!w.length) return false;
      if (P.index >= w.length) {
        if (WP.settings.loop) P.index = 0; else return false;
      }
      var word = w[P.index], plan = planFor(word);
      var legato = P.phase === 'hold' || (P.phase === 'release' && F < soundingUntil);
      // Coda of the previous word still to play: squeeze it in front of this word.
      var coda = [];
      if (P.phase === 'hold' && curPlan) {
        coda = curPlan.coda.map(function (s) { return segOut(s); });
        emit('perform', { type: 'end', index: P.current });
      } else if (P.phase === 'release' && legato) {
        coda = unplayedCoda(F);
      }
      var gone = cancelAfter(F);
      var segs = [], leadMs = 0;
      var cd = sumDur(coda);
      if (cd > 0) {
        var k = Math.min(1, T.QUICK_CODA_MS / cd);
        coda.forEach(function (s) { s.dur = Math.round(s.dur * k); segs.push(s); });
        leadMs = sumDur(segs);
      }
      plan.onset.forEach(function (s) { segs.push(segOut(s)); });
      segs.push(segOut(plan.nucleus.seg));
      var hz = noteHz(word.note);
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
      // Vibrato at the word start follows X; if a vib change was just taken back, restate it to be sure.
      var vibCancelled = gone.some(function (e) { return e.type === 'vib'; });
      if (vibCancelled || vibAt(F) !== held.vib) send({ t: F, type: 'vib', on: held.vib });
      // A word marked vibrato turns it on by itself after a short delay (harmless if X already holds it on;
      // it keeps the word's vibrato coming if X is released before then).
      autoAt = null;
      if (word.vib) {
        autoAt = F + ms2f(T.AUTO_VIB_MS);
        send({ t: autoAt, type: 'vib', on: true, _auto: true });
      }
      pitchHz = hz; holdStart = F; holdSegs = segs; curWord = word; curPlan = plan;
      P.phase = 'hold'; P.current = P.index; P.index++;
      soundingUntil = Infinity;
      emit('perform', { type: 'start', index: P.current, legato: legato });
      wordEvent();
      return true;
    }

    function release(F) {
      var plan = curPlan; if (!plan) { P.phase = 'idle'; return; }
      cancelAfter(F); // the word's pending auto-vibrato, if it has not started yet
      var segs = [];
      var n2 = plan.nucleus.seg2;
      if (n2) segs.push(segOut(n2, T.DIPH_REL_MS));
      relCoda = sumDur(segs);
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
      send({ t: gainAt, type: 'gain', value: 0, ms: fadeMs });
      soundingUntil = gainAt + ms2f(fadeMs);
      holdStart = F; holdSegs = segs;
      P.phase = 'release';
      emit('perform', { type: 'end', index: P.current });
    }

    function stop(F) {
      cancelAfter(F);
      send({ t: F, type: 'stop' });
      if (vibAt(F)) send({ t: F, type: 'vib', on: false });
      held.next = false; held.vib = false; autoAt = null;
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

    // Set the next word to sing (e.g. "start here" in the editor). A sounding word stays highlighted.
    P.setIndex = function (i) {
      var n = words().length;
      i = Math.max(0, Math.min(n, Math.floor(+i || 0)));
      P.index = i;
      if (P.phase !== 'hold') P.current = -1;
      wordEvent();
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
          prune(F);
          if (!vibAt(F)) send({ t: F, type: 'vib', on: true });
          emit('perform', { type: 'vib', on: true, index: P.current });
          return true;
        case 'back':
          if (P.phase === 'hold') {
            // A word is sounding: keep it highlighted, only move what plays next.
            P.index = Math.max(0, P.index - 1);
          } else {
            P.index = Math.max(0, P.index - 1);
            P.current = P.index - 1;
          }
          wordEvent();
          return true;
        case 'home':
          P.index = 0;
          if (P.phase !== 'hold') P.current = -1;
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
        prune(F);
        // Back to the word's own vibrato: a vibrato word keeps it once its auto-vibrato has started; if that
        // is still pending, vibrato goes off now and the queued auto event turns it on at its time.
        var own = autoAt != null && autoAt <= F && P.phase !== 'idle' && F < soundingUntil;
        if (own) return true;
        if (vibAt(F)) send({ t: F, type: 'vib', on: false });
        emit('perform', { type: 'vib', on: false, index: P.current });
        return true;
      }
      return false;
    };

    // Stop and forget everything (used when the clock changes or a render starts).
    P.reset = function () {
      log = []; maxT = -Infinity; autoAt = null;
      held.next = held.vib = false; P.phase = 'idle'; soundingUntil = 0;
      curPlan = null; curWord = null; holdSegs = [];
    };
    // Kept for callers of the old queued design: nothing is held back any more.
    P.flushAll = function () {};
    // Events sent for after `frame` (default: now) that a new key action would cancel.
    P.pending = function (frame) {
      var F = frame == null ? opts.now() : frame;
      return log.filter(function (e) { return e.t > F; }).map(function (e) { return Object.assign({}, e); });
    };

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
        hz: pitchHz, vib: vibAt(now), zHeld: held.next, xHeld: held.vib,
        frame: now, rate: rate(), pending: P.pending(now).length,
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
  // Latency stats: core.js stamps the key event (P.lastKeyStamp, performance.now() timebase) before calling
  // keyDown/keyUp and clears it after, so only the key's own first event is measured.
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
  var perf = WP.makePerformer({ sink: liveSink, now: liveNow, rate: liveRate, emit: true });
  // When the audio clock appears (voice started) frames jump: drop any timing state from the old clock.
  var baseKeyDown = perf.keyDown;
  function checkClock() {
    var on = !!(WP.voice && WP.voice.started);
    if (on !== clockLive) { clockLive = on; perf.reset(); perf.forgetSettings(); }
  }
  // A performance key pressed by the player while the preview plays stops the preview first, then acts.
  var STOPS_PREVIEW = { next: 1, back: 1, home: 1, stop: 1 };
  function stopPreviewFor(code) {
    var Pv = WP.preview;
    if (!Pv || !Pv.playing() || Pv.driving()) return;
    var a = WP.KEY_ACTIONS.indexOf(code) >= 0 ? code : WP.actionFor(code);
    if (STOPS_PREVIEW[a]) Pv.stop();
  }
  perf.keyDown = function (code, frame) { checkClock(); stopPreviewFor(code); return baseKeyDown(code, frame); };
  var baseSetIndex = perf.setIndex;
  perf.setIndex = function (i) {
    var Pv = WP.preview;
    if (Pv && Pv.playing() && !Pv.driving()) Pv.stop();
    return baseSetIndex(i);
  };
  var baseKeyUp = perf.keyUp;
  perf.keyUp = function (code, frame) { checkClock(); return baseKeyUp(code, frame); };
  WP.perform = perf;
  WP.perform.clearPlanCache = clearPlanCache;
  WP.perform.planFor = planFor;
})(typeof window !== 'undefined' ? window : globalThis);
