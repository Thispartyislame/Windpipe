// Pure logic of core.js and js/perform/ in Node (vm, fake window): notes, RNG, settings persistence,
// key handling, performer event order, song model and JSON round-trip. Speech is stubbed so this test
// only depends on dev-perform files.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { check, ROOT } = require('./lib');

function makeEnv(store, search) {
  const listeners = {};
  const ls = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  const win = {
    location: { search: search || '' },
    localStorage: ls,
    console: { error: (...a) => { throw new Error('console.error: ' + a.join(' ')); }, log: console.log },
    performance: { now: () => win.__now },
    __now: 1000,
    setTimeout: (f) => 0, clearTimeout: () => {}, setInterval: (f) => { win.__iv = f; return 1; }, clearInterval: () => { win.__iv = null; },
    addEventListener: (n, f) => { (listeners[n] = listeners[n] || []).push(f); },
    document: { addEventListener: () => {}, body: {}, hidden: false },
    Promise, JSON, Math, Object, Array, Number, String, Int32Array, Float32Array, Infinity, isFinite, Date
  };
  win.window = win; win.globalThis = win;
  const ctx = vm.createContext(win);
  return { ctx, win, listeners };
}

// Stub speech: plan from a tiny table; letters 'a','i','u' etc. -> fake segs with ph names.
const STUB = `
(function(){
  var N={tongueX:.5,tongueY:.5,lipOpen:.6,lipRound:.2,tipPlace:.5,tipClose:0,backClose:0,velum:0,voice:1,fric:0,asp:0};
  function seg(ph, o, dur, burst){ return {ph:ph, ctrl:Object.assign({},N,o||{}), dur:dur||60, burst:!!burst}; }
  var T={S:{type:'fric'},T:{type:'stop'},N:{type:'nasal'},AY:{type:'diph'},AA:{type:'vowel'},M:{type:'nasal'},D:{type:'stop'}};
  WP.speech={NEUTRAL:N, PHONEMES:T,
    lyrics:function(text){var out=[];String(text).split(/\\n|\\//).forEach(function(line){line.split(/\\s+/).filter(Boolean).forEach(function(p){var c=p.replace(/[^A-Za-z']/g,'').toLowerCase(); if(c) out.push({text:c,display:p,brk:false});}); if(out.length) out[out.length-1].brk=true;}); if(out.length) out[out.length-1].brk=false; return out;},
    phonemes:function(w){return w.toUpperCase();},
    plan:function(text, ph){
      // 'sat' -> onset S, nucleus AA, coda T ; 'my' -> M + AY(diph) ; 'ah' -> AA ; 'man' -> M AA N
      var P={sat:[['S'],'AA',['T']], my:[['M'],'AY',[]], ah:[[],'AA',[]], man:[['M'],'AA',['N']], sad:[['S'],'AA',['D']], hold:[['M'],'AA',['N','D']]}[text]||[[],'AA',[]];
      return {text:text, ph:ph||text.toUpperCase(),
        onset:P[0].map(function(p){return seg(p,{fric:p==='S'?1:0, voice:p==='S'?0:1},80);}),
        nucleus:{seg:seg(P[1],{tongueY:.9},150), seg2:P[1]==='AY'?seg('IY',{tongueX:.9,tongueY:.1},100):null},
        coda:P[2].map(function(p){return seg(p,{tipClose:1, voice:p==='T'?0:1},70,p==='T'||p==='D');})};
    }};
})();`;

function load(store, search) {
  const env = makeEnv(store, search);
  const run = (code, name) => vm.runInContext(code, env.ctx, { filename: name });
  run(fs.readFileSync(path.join(ROOT, 'js/core.js'), 'utf8'), 'core.js');
  run(STUB, 'stub-speech.js');
  for (const f of ['song', 'performer', 'preview', 'storage', 'debug']) {
    run(fs.readFileSync(path.join(ROOT, 'js/perform', f + '.js'), 'utf8'), f + '.js');
  }
  return env;
}

function offline(WP, song, script) {
  return WP.debug.events(song, script, { rate: 1000 }).events; // 1 frame = 1 ms for easy reading
}
const brief = evs => evs.filter(e => e.type !== 'set').map(e => {
  let s = e.t + ':' + e.type;
  if (e.type === 'seq') s += '[' + e.segs.map(x => x.ph).join(',') + ']';
  if (e.type === 'gain') s += '=' + e.value;
  if (e.type === 'vib') s += '=' + (e.on ? 1 : 0);
  if (e.type === 'pitch') s += '=' + Math.round(e.hz) + '/' + e.glide;
  return s;
});

module.exports = async function () {
  // ---------- notes ----------
  let { win } = load({});
  let WP = win.WP;
  check(WP.noteToHz('A4') === 440, 'A4 = 440');
  check(Math.abs(WP.noteToHz('A3') - 220) < 1e-9, 'A3 = 220');
  check(WP.noteToMidi('C4') === 60 && WP.noteToMidi('Bb2') === 46 && WP.noteToMidi('F#3') === 54, 'noteToMidi');
  check(WP.noteToMidi('c#4') === 61 && WP.noteToMidi('B#3') === 60 && WP.noteToMidi('Cb4') === 59, 'noteToMidi case/enharmonic');
  check(WP.noteToMidi('H2') === null && WP.noteToMidi('') === null && WP.noteToMidi('A') === null, 'bad notes null');
  check(WP.midiToNote(61) === 'C#4' && WP.midiToNote(46) === 'A#2' && WP.midiToNote(21) === 'A0', 'midiToNote sharps');
  check(WP.normNote('bb2') === 'A#2', 'normNote');
  const hn = WP.hzToNote(445);
  check(hn.note === 'A4' && hn.cents === 20, 'hzToNote ' + JSON.stringify(hn));

  // ---------- RNG ----------
  WP.seed(5); const a = [WP.rand(), WP.rand(), WP.rand()];
  WP.seed(5); const b = [WP.rand(), WP.rand(), WP.rand()];
  check(JSON.stringify(a) === JSON.stringify(b), 'seed repeats');
  const r2 = WP.makeRng(5); check(r2() === a[0], 'makeRng(5) matches seed(5)');
  let sum = 0, mn = 1, mx = 0; const r3 = WP.makeRng(123);
  for (let i = 0; i < 20000; i++) { const v = r3(); sum += v; mn = Math.min(mn, v); mx = Math.max(mx, v); }
  check(Math.abs(sum / 20000 - 0.5) < 0.01 && mn >= 0 && mx < 1, 'rng uniform-ish');

  // ---------- settings persistence ----------
  const store = {};
  ({ win } = load(store)); WP = win.WP;
  check(WP.settings.vibDepth === 35 && WP.settings.keys.next === 'KeyZ', 'defaults');
  let got = null; WP.on('settings', s => { got = s; });
  WP.setSetting('vibDepth', 500);
  check(WP.settings.vibDepth === 100 && got === WP.settings, 'clamped + emitted');
  WP.setSetting('loop', 1); WP.bindKey('next', 'KeyX');
  check(WP.settings.keys.next === 'KeyX' && WP.settings.keys.vib === 'KeyZ', 'bindKey swaps');
  check(WP.setSetting('tempo', 'abc') === false, 'bad value rejected');
  ({ win } = load(store)); WP = win.WP;
  check(WP.settings.vibDepth === 100 && WP.settings.loop === true && WP.settings.keys.next === 'KeyX', 'settings persisted');
  // broken storage must not break boot
  const bad = { 'windpipe.settings': '{nope', 'windpipe.song': '[1,2' };
  ({ win } = load(bad)); WP = win.WP;
  check(WP.settings.vibDepth === 35 && WP.perform.song.words.length > 10, 'broken storage ignored');
  // throwing localStorage
  { const env = makeEnv({}); env.win.localStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/core.js'), 'utf8'), env.ctx);
    check(env.win.WP.setSetting('volume', 0.5) === true, 'setSetting works without storage'); }

  // ---------- key handling ----------
  let env = load({}); WP = env.win.WP;
  const calls = [];
  WP.perform.keyDown = c => calls.push('d' + c); WP.perform.keyUp = c => calls.push('u' + c);
  const kd = env.listeners.keydown[0], ku = env.listeners.keyup[0];
  const ev = (code, o = {}) => Object.assign({ code, key: code, target: env.win.document.body, repeat: false, preventDefault() { this.prevented = true; }, timeStamp: 1 }, o);
  kd(ev('KeyZ')); kd(ev('KeyZ', { repeat: true })); ku(ev('KeyZ'));
  const input = { tagName: 'INPUT', getAttribute: () => 'text', blur() {} };
  const area = { tagName: 'TEXTAREA', getAttribute: () => null, blur() {} };
  const ce = { tagName: 'DIV', isContentEditable: true, getAttribute: () => null };
  const cb = { tagName: 'INPUT', getAttribute: () => 'checkbox' };
  kd(ev('KeyZ', { target: input })); ku(ev('KeyZ', { target: input }));
  kd(ev('KeyX', { target: area })); kd(ev('KeyZ', { target: ce }));
  kd(ev('KeyX', { target: cb })); ku(ev('KeyX', { target: cb }));
  kd(ev('KeyZ', { ctrlKey: true })); kd(ev('KeyQ'));
  // keyup without a forwarded keydown is ignored (keydown happened in a text field)
  ku(ev('KeyX'));
  // held key released on window blur
  kd(ev('KeyZ')); env.listeners.blur[0]();
  check(calls.join(' ') === 'dKeyZ uKeyZ dKeyX uKeyX dKeyZ uKeyZ', 'key forwarding: ' + calls.join(' '));
  // rebinding capture
  WP.captureKey('vib'); kd(ev('KeyC'));
  check(WP.settings.keys.vib === 'KeyC' && WP.actionFor('KeyC') === 'vib', 'capture rebinding');

  // ---------- performer: scripted sequences ----------
  ({ win } = load({})); WP = win.WP;
  const song = { title: 't', tempo: 120, words: [
    { text: 'sat', note: 'A3' }, { text: 'my', note: 'C4', vib: true }, { text: 'ah', note: 'E4', accent: true, glide: 100 }, { text: 'man', note: 'A3' }] };
  // Z tap on "sat" (voiceless stop coda), long hold of "my"
  let evs = offline(WP, song, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.2, key: 'KeyZ', down: false },
    { t: 1.0, key: 'KeyZ', down: true }, { t: 2.0, key: 'KeyZ', down: false }]);
  let s = brief(evs).join(' ');
  check(s === '0:pitch=220/0 0:gain=1 0:seq[S,AA] 200:seq[T,] 330:gain=0 1000:pitch=262/0 1000:gain=1 1000:seq[M,AY] 1280:vib=1 2000:seq[IY,IY,] 2110:gain=0',
    'tap+hold events: ' + s);
  check(evs.filter(e => e.type === 'set').length === WP.SOUND_SETTINGS.length && evs[0].type === 'set', 'settings sent first');
  // Z during coda (legato): second Z before the first word's fade
  evs = offline(WP, song, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.3, key: 'KeyZ', down: false }, { t: 0.32, key: 'KeyZ', down: true }, { t: 0.6, key: 'KeyZ', down: false }]);
  s = brief(evs).join(' ');
  // the unplayed part of the released word's coda (T, 20 ms in) is squeezed in front of the next word
  check(s === '0:pitch=220/0 0:gain=1 0:seq[S,AA] 300:seq[T,] 320:gain=1 320:seq[T,M,AY] 370:pitch=262/60 600:vib=1 600:seq[IY,IY,] 710:gain=0',
    'legato during coda: ' + s);
  // Z pressed again while still held (missed keyup): quick coda squeezed, glide to the new pitch after it
  ({ win } = load({})); WP = win.WP;
  const P = WP.makePerformer({ sink: e => out.push(e), now: () => 0, rate: () => 1000, emit: false });
  var out = []; P.setSong(WP.song.validate(song).song, { silent: true });
  P.keyDown('KeyZ', 0); P.keyDown('KeyZ', 500);
  s = brief(out).join(' ');
  check(s === '0:pitch=220/0 0:gain=1 0:seq[S,AA] 500:gain=1 560:pitch=262/60 500:seq[T,M,AY] 780:vib=1', 'Z while held (auto-vib sent ahead with its real frame): ' + s);
  // X before Z, X across words, auto vib suppressed when X held, X up keeps word vib
  evs = offline(WP, song, [{ t: 0, key: 'KeyX', down: true }, { t: 0.1, key: 'KeyZ', down: true }, { t: 0.4, key: 'KeyZ', down: false },
    { t: 0.5, key: 'KeyZ', down: true }, { t: 0.9, key: 'KeyX', down: false }, { t: 1.2, key: 'KeyZ', down: false }]);
  s = brief(evs).join(' ');
  check(s === '0:vib=1 100:pitch=220/0 100:gain=1 100:seq[S,AA] 400:seq[T,] 500:gain=1 500:pitch=262/60 500:seq[M,AY] 780:vib=1 1200:seq[IY,IY,] 1310:gain=0',
    'X before Z / across words: ' + s);
  // X up during a non-vib word turns it off
  evs = offline(WP, song, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.1, key: 'KeyX', down: true }, { t: 0.3, key: 'KeyX', down: false }, { t: 0.5, key: 'KeyZ', down: false }]);
  s = brief(evs).join(' ');
  check(s.includes('100:vib=1') && s.includes('300:vib=0'), 'X on/off: ' + s);
  // accent + per-word glide; Backspace / Home / Esc; end of song; loop
  evs = offline(WP, song, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.1, key: 'KeyZ', down: false }, { t: 0.15, key: 'KeyZ', down: true }, { t: 0.2, key: 'KeyZ', down: false },
    { t: 0.25, key: 'Backspace', down: true }, { t: 0.3, key: 'KeyZ', down: true }, { t: 0.4, key: 'KeyZ', down: false },
    { t: 0.45, key: 'KeyZ', down: true }, { t: 0.5, key: 'Escape', down: true }, { t: 0.55, key: 'KeyZ', down: false },
    { t: 1.0, key: 'KeyZ', down: true }, { t: 1.1, key: 'KeyZ', down: false }, { t: 1.2, key: 'KeyZ', down: true }, { t: 1.3, key: 'KeyZ', down: false },
    { t: 1.4, key: 'Home', down: true }, { t: 1.5, key: 'KeyZ', down: true }]);
  s = brief(evs).join(' ');
  // words: sat(0) my(150) [back] my(300) ah(450, accent, glide 100) [esc 500] man(1000) [end: 1200 ignored] [home] sat(1500)
  const starts = evs.filter(e => e.type === 'seq' && e.segs.length > 1 && e.segs[e.segs.length - 1].ph !== '').map(e => e.t + ':' + e.segs.map(x => x.ph).join(','));
  check(starts.join(' ') === '0:S,AA 150:T,M,AY 300:M,AY 1000:M,AA 1500:S,AA', 'word starts: ' + starts.join(' ') + ' | ' + s);
  check(!/:gain=0/.test(s.split(' 1000:')[0]), 'fades taken back by cancel: ' + s);
  check(s.includes('450:seq[AA]') && s.includes('450:accent') && s.includes('450:pitch=330/100'), 'accent/glide: ' + s);
  check(s.includes('500:stop') && !/5[0-9][0-9]:gain=0/.test(s.replace('500:stop', '')), 'esc stops, no stale fade: ' + s);
  check(!s.includes('1200:'), 'end of song ignores Z: ' + s);
  WP.setSetting('loop', true);
  evs = offline(WP, song, [0, 1, 2, 3, 4].flatMap(i => [{ t: i, key: 'KeyZ', down: true }, { t: i + 0.5, key: 'KeyZ', down: false }]));
  check(brief(evs).filter(x => /:seq\[/.test(x) && !/,\]$/.test(x)).map(x => x.split(':')[0]).join(',') === '0,1000,2000,3000,4000', 'loop wraps');
  WP.setSetting('loop', false);
  // events are time-ordered and deterministic
  const e1 = JSON.stringify(offline(WP, song, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.5, key: 'KeyZ', down: false }]));
  const e2 = JSON.stringify(offline(WP, song, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.5, key: 'KeyZ', down: false }]));
  check(e1 === e2, 'deterministic events');

  // ---- bug class: quick re-tap after release keeps the unplayed coda (squeezed) ----
  const song2 = { words: [{ text: 'hold', note: 'A3' }, { text: 'sat', note: 'C4', vib: true }, { text: 'ah', note: 'E4' }] };
  evs = offline(WP, song2, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.3, key: 'KeyZ', down: false }, { t: 0.33, key: 'KeyZ', down: true }, { t: 0.6, key: 'KeyZ', down: false }]);
  let st2seq = evs.filter(e => e.type === 'seq' && e.t === 330)[0];
  check(st2seq && st2seq.segs.map(x => x.ph).join(',') === 'N,D,S,AA' && st2seq.segs[0].dur + st2seq.segs[1].dur <= 61, 're-tap keeps coda N,D: ' + JSON.stringify(st2seq && st2seq.segs.map(x => x.ph + ':' + x.dur)));
  check(!evs.some(e => e.type === 'gain' && e.value === 0 && e.t < 600), 're-tap: old fade cancelled: ' + brief(evs).join(' '));
  evs = offline(WP, song2, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.3, key: 'KeyZ', down: false }, { t: 0.45, key: 'KeyZ', down: true }]);
  st2seq = evs.filter(e => e.type === 'seq' && e.t === 450)[0];
  check(st2seq && st2seq.segs.map(x => x.ph).join(',') === 'S,AA', 'coda already played: no repeat: ' + JSON.stringify(st2seq && st2seq.segs.map(x => x.ph)));
  // ---- bug class: a short X tap keeps the word's own auto-vibrato ----
  evs = offline(WP, song2, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.1, key: 'KeyZ', down: true }, { t: 0.15, key: 'KeyX', down: true }, { t: 0.2, key: 'KeyX', down: false }, { t: 1.0, key: 'KeyZ', down: false }]);
  s = brief(evs).filter(x => /vib/.test(x)).join(' ');
  check(s === '150:vib=1 200:vib=0 380:vib=1', 'X tap before auto-vib: ' + s);
  evs = offline(WP, song2, [{ t: 0, key: 'KeyZ', down: true }, { t: 0.1, key: 'KeyZ', down: true }, { t: 0.5, key: 'KeyX', down: true }, { t: 0.6, key: 'KeyX', down: false }, { t: 1.0, key: 'KeyZ', down: false }]);
  s = brief(evs).filter(x => /vib/.test(x)).join(' ');
  check(s === '380:vib=1', 'X tap after auto-vib keeps it: ' + s);
  // ---- bug class: future events go out at once with their real frame; a new key sends cancel first ----
  {
    const outL = [];
    const PL = WP.makePerformer({ sink: e => outL.push(e), now: () => 0, rate: () => 1000, emit: false });
    PL.setSong(WP.song.validate(song2).song, { silent: true });
    PL.keyDown('KeyZ', 0); PL.keyUp('KeyZ', 300);
    const fade = outL.filter(e => e.type === 'gain' && e.value === 0)[0];
    check(fade && fade.t === 300 + 140 + 60, 'fade sent at once with its own frame: ' + JSON.stringify(fade));
    check(PL.pending(300).length === 1 && PL.state(300).pending === 1, 'pending fade');
    PL.keyDown('KeyZ', 330);
    const ci = outL.findIndex(e => e.type === 'cancel');
    check(ci > 0 && outL[ci].from === 331 && outL[ci].t === 330 && outL.slice(ci + 1).every(e => e.t >= 330), 'cancel before the new word: ' + JSON.stringify(outL[ci]));
    const nC = outL.filter(e => e.type === 'cancel').length;
    PL.keyDown('KeyX', 340); PL.keyUp('KeyX', 350);
    check(outL.filter(e => e.type === 'cancel').length === nC, 'X does not cancel');
    PL.keyDown('Escape', 360);
    check(outL[outL.length - 2].type === 'cancel' && outL[outL.length - 1].type === 'stop' && outL[outL.length - 1].t === 360, 'Esc cancels then stops: ' + JSON.stringify(outL.slice(-3)));
  }
  // ---- nit: Backspace while a word is held keeps the sounding word highlighted ----
  {
    const PL = WP.makePerformer({ sink: () => {}, now: () => 0, rate: () => 1000, emit: false });
    PL.setSong(WP.song.validate(song2).song, { silent: true });
    PL.keyDown('KeyZ', 0); PL.keyUp('KeyZ', 100); PL.keyDown('KeyZ', 200);
    PL.keyDown('Backspace', 250);
    let st = PL.state(260);
    check(st.current === 1 && st.index === 1 && st.word === 'sat' && st.phase === 'hold', 'backspace while held: ' + JSON.stringify([st.current, st.index, st.word]));
    PL.keyDown('Backspace', 270); st = PL.state(280);
    check(st.current === 1 && st.index === 0, 'backspace twice while held moves only next: ' + JSON.stringify([st.current, st.index]));
    PL.keyUp('KeyZ', 300); PL.keyDown('KeyZ', 400);
    check(PL.state(410).word === 'hold', 'next Z sings the word stepped back to');
  }
  // ---- bug class: player keys stop the preview first ----
  {
    const sw = []; WP.on('word', e => sw.push(e.index));
    WP.perform.setSong(WP.song.validate(song2).song);
    WP.perform.keyDown('Escape'); WP.perform.keyDown('Home');
    await WP.preview.play();
    check(WP.preview.playing() && typeof win.__iv === 'function', 'preview playing');
    win.__now += 700; win.__iv(); // preview reaches word 1
    check(WP.perform.current >= 0, 'preview is singing: ' + WP.perform.current);
    WP.perform.keyDown('KeyZ');
    check(!WP.preview.playing() && WP.perform.current === 0 && WP.perform.index === 1 && WP.perform.state().phase === 'hold', 'Z during preview stops it and sings word 0: ' + JSON.stringify(WP.perform.state()));
    WP.perform.keyUp('KeyZ');
    for (const k of ['Backspace', 'Home', 'Escape']) {
      await WP.preview.play(); win.__now += 700; win.__iv();
      WP.perform.keyDown(k);
      check(!WP.preview.playing(), k + ' stops the preview');
    }
    await WP.preview.play(); win.__now += 700; win.__iv();
    WP.perform.keyDown('KeyX'); check(WP.preview.playing(), 'X does not stop the preview'); WP.perform.keyUp('KeyX');
    WP.preview.stop(); WP.perform.keyDown('Escape');
    win.__now += 1000;
  }
  // ---- latency stats measure the key's own send ----
  WP.perform.stats.keyToSendMs = null;
  WP.forwardKey('down', 'Backspace', { timeStamp: win.__now - 3 });
  check(WP.perform.lastKeyStamp == null, 'stamp cleared after a key that sends nothing');
  WP.perform.keyDown('KeyZ'); WP.perform.keyUp('KeyZ');
  check(WP.perform.stats.keyToSendMs == null, 'no stale stamp measured');
  WP.forwardKey('down', 'KeyZ', { timeStamp: win.__now - 2 });
  check(WP.perform.stats.keyToSendMs === 2, 'keyToSendMs: ' + WP.perform.stats.keyToSendMs);
  WP.forwardKey('up', 'KeyZ', null); WP.perform.keyDown('Escape'); WP.perform.keyDown('Home');

  // ---- nits: loop parsing, duplicate keys, note range ----
  check(WP.cleanSetting('loop', 'false') === false && WP.cleanSetting('loop', 'true') === true && WP.cleanSetting('loop', 1) === true && WP.cleanSetting('loop', 'maybe') === undefined, 'loop parse');
  check(JSON.stringify(WP.cleanSetting('keys', { next: 'KeyQ', vib: 'KeyQ' })) === JSON.stringify(Object.assign({}, WP.DEFAULT_KEYS, { next: 'KeyQ' })), 'dup key -> default: ' + JSON.stringify(WP.cleanSetting('keys', { next: 'KeyQ', vib: 'KeyQ' })));
  check(JSON.stringify(WP.cleanSetting('keys', { next: 5, vib: 'KeyZ' })) === JSON.stringify(WP.DEFAULT_KEYS), 'bad + clashing keys -> defaults');
  check(WP.cleanSetting('keys', { next: 'KeyA', vib: 'KeyS', back: 'KeyD', home: 'KeyF', stop: 'KeyG' }).stop === 'KeyG', 'valid custom keys kept');
  check(WP.normNote('C6') === 'C6' && WP.normNote('C1') === 'C1' && WP.normNote('C#6') === null && WP.normNote('B0') === null, 'note range');
  const rng = WP.song.validate({ words: [{ text: 'a', note: 'D3' }, { text: 'b', note: 'C#9' }, { text: 'c', note: 'G-1' }] });
  check(rng.ok && rng.song.words.map(w => w.note).join() === 'D3,D3,D3', 'out-of-range notes rejected: ' + JSON.stringify(rng.song.words));

  // live performer: word/perform events and state
  const seen = [];
  WP.on('perform', e => seen.push(e.type + e.index)); WP.on('word', e => seen.push('w' + e.index + '>' + e.next));
  WP.perform.setSong(WP.song.validate(song).song);
  WP.perform.keyDown('KeyZ'); let st = WP.perform.state();
  check(st.phase === 'hold' && st.word === 'sat' && st.index === 1 && st.zHeld, 'state hold ' + JSON.stringify(st));
  WP.perform.keyUp('KeyZ'); WP.perform.keyDown('Backspace'); WP.perform.keyDown('Escape');
  check(seen.join(' ') === 'w-1>0 start0 w0>1 end0 w-1>0 stop-1', 'emitted: ' + seen.join(' '));

  // ---------- song model ----------
  const st0 = WP.song.starter();
  check(st0.words.map(w => w.text).join(' ') === "oh my voice is made of air every word I hold is here press the key and sing along that's the way I sing this song", 'starter words');
  const midis = st0.words.map(w => WP.noteToMidi(w.note));
  check(Math.min(...midis) >= WP.noteToMidi('E3') && Math.max(...midis) <= WP.noteToMidi('E4'), 'starter range');
  check(st0.words.filter(w => w.brk).length === 3, 'starter phrase breaks');
  check(WP.song.lyricsOf(st0).split('\n').length === 4, 'lyricsOf lines');
  // round-trip
  const rt = WP.song.validate(JSON.parse(JSON.stringify(WP.storage.snapshot(st0))));
  check(rt.ok && JSON.stringify(rt.song.words) === JSON.stringify(st0.words), 'json round-trip');
  // bad json rejected
  for (const badJson of ['', 'nope', '[]', '{}', '{"words":[]}', '{"words":[{"text":""}]}', '{"version":9,"words":["a"]}', 'null']) {
    check(!WP.song.validate(badJson).ok, 'should reject ' + badJson);
  }
  // old/sloppy json repaired
  const fix = WP.song.validate({ words: ['oh', { text: 'my', note: 'zz', len: -3, glide: 'x' }, { text: 'hi', note: 'bb3', ph: ' hh  ay1 ' }], settings: { vibDepth: 900, keys: { next: 'KeyQ' }, junk: 1 } });
  check(fix.ok && fix.song.words[1].note === 'A3' && fix.song.words[1].len === 0.125 && fix.song.words[1].glide === null &&
    fix.song.words[2].note === 'A#3' && fix.song.words[2].ph === 'HH AY1' && fix.song.settings.vibDepth === 100 && !fix.song.settings.keys && !('junk' in fix.song.settings), 'repair: ' + JSON.stringify(fix));
  // fromLyrics keeps notes of unchanged words
  const base = WP.song.validate({ words: [{ text: 'oh', note: 'C4', vib: true }, { text: 'my', note: 'D4' }, { text: 'voice', note: 'E4', len: 2 }] }).song;
  let fl = WP.song.fromLyrics('oh, my sweet voice', base);
  check(fl.words.map(w => w.text + '=' + w.note).join(' ') === 'oh,=C4 my=D4 sweet=D4 voice=E4' && fl.words[0].vib && fl.words[3].len === 2, 'insert: ' + fl.words.map(w => w.text + '=' + w.note).join(' '));
  fl = WP.song.fromLyrics('oh my choice', base);
  check(fl.words[2].note === 'E4' && fl.words[2].len === 2, 'replaced word keeps slot note');
  fl = WP.song.fromLyrics('oh / voice', base);
  check(fl.words.length === 2 && fl.words[0].brk && fl.words[1].note === 'E4', 'delete + brk');

  // ---------- storage ----------
  const st2 = {};
  ({ win } = load(st2)); WP = win.WP;
  WP.perform.song.words[0].note = 'G3';
  check(WP.storage.save() && JSON.parse(st2['windpipe.song']).words[0].note === 'G3', 'save');
  ({ win } = load(st2)); WP = win.WP;
  check(WP.perform.song.words[0].note === 'G3', 'load on boot');
  let imp = await WP.storage.importJson('{"broken":');
  check(!imp.ok && WP.perform.song.words[0].note === 'G3', 'bad import keeps song');
  imp = await WP.storage.importJson(JSON.stringify({ version: 1, title: 'X', tempo: 100, settings: { vibRate: 7 }, words: [{ text: 'la', note: 'C4' }] }));
  check(imp.ok && WP.perform.song.title === 'X' && WP.settings.vibRate === 7 && WP.settings.tempo === 100 && WP.perform.index === 0, 'import applies');

  // ---------- preview script ----------
  const sc = WP.preview.script(WP.song.validate(song).song, { tempo: 120 });
  check(sc.length === 8 && sc[2].t === 0.5 && sc[1].t < 0.5 && sc[1].down === false, 'preview script ' + JSON.stringify(sc));
};
