// Windpipe touch controls: on-screen SING (hold = next/Z), VIB (hold = vib/X), Back and Home buttons that
// drive WP.perform exactly like the keys. Shown on coarse-pointer (touch) screens or with ?touch=1.
// Each button follows its own pointer (setPointerCapture), so SING and VIB can be held at once with two
// thumbs; pointercancel / lost capture count as a release so a note never sticks.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};
  var touch = ui.touch = { enabled: false, held: {} };

  touch.wanted = function () {
    if (/[?&]touch=1(&|$)/.test(location.search)) return true;
    if (/[?&]touch=0(&|$)/.test(location.search)) return false;
    try { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch (e) { return false; }
  };

  // Performer calls, in order. While the audio engine is starting (first SING tap), presses and releases
  // wait for it so the first word is heard, and keep their order.
  var chain = null;
  function run(action, down) {
    var P = WP.perform; if (!P) return;
    var go = function () {
      try { if (down) P.keyDown(action); else P.keyUp(action); } catch (e) { console.error('touch ' + action, e); }
    };
    if (chain) { chain = chain.then(go); return; }
    go();
  }
  // Start audio synchronously inside the gesture (iOS needs the AudioContext made/resumed in it).
  function audioForPlay() {
    if (WP.test || !WP.voice || typeof WP.voice.start !== 'function' || !ui.ensureAudio) return;
    var st = ui.audioState ? ui.audioState() : 'off';
    if (st === 'running') return;
    var p = ui.ensureAudio();
    // only a fresh start is waited for; a resume of a paused context must not hold keys back
    if (!WP.voice.started && p && p.then && !chain) {
      var c = chain = p.catch(function () { /* the start card shows the error */ }).then(function () { if (chain === c) chain = null; });
    }
  }

  function press(btn, action, e) {
    if (touch.held[action] != null) return; // already held by another finger
    touch.held[action] = e ? e.pointerId : -1;
    btn.classList.add('down');
    if (action === 'next' || action === 'vib') audioForPlay();
    if (ui.editor && ui.editor.closePopover) ui.editor.closePopover();
    run(action, true);
  }
  function release(btn, action) {
    if (touch.held[action] == null) return;
    delete touch.held[action];
    btn.classList.remove('down');
    if (action === 'next' || action === 'vib') run(action, false);
  }
  touch.releaseAll = function () {
    Object.keys(touch.held).forEach(function (a) {
      var b = document.querySelector('#touchBar [data-action="' + a + '"]');
      if (b) release(b, a);
    });
  };

  function bind(btn) {
    var action = btn.dataset.action;
    btn.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault(); // no focus, no compat mouse events, no text selection
      try { btn.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      press(btn, action, e);
    });
    var end = function (e) {
      if (touch.held[action] == null || (touch.held[action] !== e.pointerId && touch.held[action] !== -1)) return;
      release(btn, action);
    };
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('lostpointercapture', end);
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    // keyboard users (?touch=1 on desktop): Enter/Space on a focused button act like a tap
    btn.addEventListener('click', function (e) { if (e.detail === 0) { press(btn, action, null); release(btn, action); } });
  }

  touch.init = function () {
    var bar = document.getElementById('touchBar'); if (!bar) return;
    touch.enabled = touch.wanted();
    document.body.classList.toggle('touch', touch.enabled);
    bar.hidden = !touch.enabled;
    if (!touch.enabled) return;
    [].forEach.call(bar.querySelectorAll('[data-action]'), bind);
    // long-press callout / selection anywhere on the bar
    bar.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    bar.addEventListener('selectstart', function (e) { e.preventDefault(); });
    window.addEventListener('blur', touch.releaseAll);
    document.addEventListener('visibilitychange', function () { if (document.hidden) touch.releaseAll(); });
  };

  // Called every frame by main: hint on the SING button while audio is not running yet.
  var lastSub = null;
  touch.update = function (audioState) {
    if (!touch.enabled) return;
    var sub = audioState === 'running' || WP.test ? 'hold to sustain' :
      audioState === 'failed' ? 'audio failed' : 'tap to start audio';
    if (sub === lastSub) return;
    lastSub = sub;
    var el = document.getElementById('tbSingSub'); if (el) el.textContent = sub;
  };
})();
