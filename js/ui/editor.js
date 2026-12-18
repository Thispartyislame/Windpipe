// Windpipe word editor: lyric box -> word chips (word, phonemes, note), selection, note entry by typing,
// piano or arrow keys, Fill, per-word options popover, and the performance highlight.
(function () {
  'use strict';
  var WP = window.WP = window.WP || {};
  var ui = WP.ui = WP.ui || {};
  var ed = ui.editor = { selected: 0, cursor: -1, sounding: -1 };

  var lyricsEl, chipsEl, popEl, chipEls = [];
  var phCache = {};

  function autoPh(text) {
    var k = ui.soundText(text).toLowerCase();
    if (phCache[k] !== undefined) return phCache[k];
    var v = '';
    if (WP.speech && WP.speech.phonemes) { try { v = WP.speech.phonemes(k) || ''; } catch (e) { v = ''; } }
    if (Array.isArray(v)) v = v.join(' ');
    return (phCache[k] = v);
  }
  ed.autoPh = autoPh;

  function words() { var s = ui.song(); return (s && s.words) || []; }

  ed.init = function (opts) {
    lyricsEl = opts.lyrics; chipsEl = opts.chips; popEl = opts.popover;
    var t = 0;
    lyricsEl.addEventListener('input', function () {
      clearTimeout(t);
      t = setTimeout(function () { ed.applyLyrics(lyricsEl.value); }, 350);
    });
    lyricsEl.addEventListener('change', function () { clearTimeout(t); ed.applyLyrics(lyricsEl.value); });
    lyricsEl.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); lyricsEl.blur(); }
    });
    if (opts.fill) opts.fill.addEventListener('click', function () { ed.fill(ed.selected); });

    chipsEl.addEventListener('pointerdown', function (e) {
      var c = e.target.closest && e.target.closest('.chip');
      if (!c) return;
      ed.select(+c.dataset.i, false);
      if (!ui.isField(e.target) && !e.target.closest('button')) { e.preventDefault(); c.focus({ preventScroll: true }); }
    });
    // Arrow keys on the selected word (chip focused, or nothing focused).
    document.addEventListener('keydown', function (e) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      var a = document.activeElement;
      var onChip = a && a.classList && a.classList.contains('chip');
      var free = !a || a === document.body;
      if (!onChip && !free) return;
      if (!words().length) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        ed.nudge(ed.selected, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        ed.select(ed.selected + (e.key === 'ArrowRight' ? 1 : -1), true);
      } else if (e.key === 'Enter' && onChip) {
        e.preventDefault();
        var inp = chipEls[ed.selected] && chipEls[ed.selected].querySelector('.chip-note');
        if (inp) { inp.focus(); inp.select(); }
      }
    });
    document.addEventListener('pointerdown', function (e) {
      if (!popEl.hidden && !popEl.contains(e.target) && !(e.target.closest && e.target.closest('.chip-opt'))) ed.closePopover();
    });
  };

  // ---- lyrics -> song ----
  ed.applyLyrics = function (text) {
    var song = ui.song();
    var next = ui.songFromLyrics(text, song);
    if (song && sameWords(song.words, next.words)) return;
    if (ed.selected >= next.words.length) ed.selected = Math.max(0, next.words.length - 1);
    ui.commitSong(next);
  };
  function sameWords(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i].text !== b[i].text || !!a[i].brk !== !!b[i].brk) return false;
    return true;
  }

  // ---- edits ----
  function edit(i, fn) {
    var song = ui.song(); if (!song || !song.words[i]) return;
    fn(song.words[i], song);
    ui.commitSong(song);
  }
  ed.setNote = function (i, note) {
    var n = ui.normNote(note); if (!n) return false;
    edit(i, function (w) { w.note = n; });
    return true;
  };
  ed.nudge = function (i, semis) {
    var w = words()[i]; if (!w) return;
    var m = ui.noteToMidi(w.note); if (m == null) m = 57;
    m = ui.clamp(m + semis, 24, 96);
    ed.setNote(i, ui.midiToNote(m));
  };
  ed.fill = function (i) {
    var ws = words(); if (!ws[i]) return;
    var note = ws[i].note;
    var song = ui.song();
    for (var j = i + 1; j < ws.length; j++) song.words[j].note = note;
    ui.commitSong(song);
  };
  ed.setPh = function (i, ph) {
    ph = String(ph || '').trim().toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    edit(i, function (w) { w.ph = ph && ph !== autoPh(w.text) ? ph : null; });
  };
  ed.select = function (i, focus) {
    var n = words().length; if (!n) { ed.selected = 0; return; }
    i = ui.clamp(i | 0, 0, n - 1);
    if (ed.selected !== i && chipEls[ed.selected]) chipEls[ed.selected].classList.remove('sel');
    ed.selected = i;
    var c = chipEls[i];
    if (c) {
      c.classList.add('sel');
      if (focus) c.focus({ preventScroll: true });
      scrollIntoView(c);
    }
    if (ed.onSelect) ed.onSelect(i);
  };
  function scrollIntoView(c) {
    var host = chipsEl, top = c.offsetTop - host.offsetTop, bottom = top + c.offsetHeight;
    if (top < host.scrollTop + 8) host.scrollTop = Math.max(0, top - 14);
    else if (bottom > host.scrollTop + host.clientHeight - 4) host.scrollTop = bottom - host.clientHeight + 6;
  }

  // ---- rendering ----
  ed.setLyricsText = function (song) {
    if (document.activeElement === lyricsEl) return;
    var t = ui.songToLyrics(song);
    if (lyricsEl.value !== t) lyricsEl.value = t;
  };

  ed.render = function () {
    var ws = words();
    var focusInfo = captureFocus();
    chipsEl.innerHTML = '';
    chipEls = [];
    if (!ws.length) { chipsEl.appendChild(ui.el('div', 'chips-empty', 'Type lyrics on the left; each word becomes a step you sing with Z.')); return; }
    if (ed.selected >= ws.length) ed.selected = ws.length - 1;
    var frag = document.createDocumentFragment();
    ws.forEach(function (w, i) {
      var c = ui.el('div', 'chip');
      c.tabIndex = 0; c.dataset.i = i; c.setAttribute('role', 'listitem');
      var word = ui.el('div', 'chip-word', w.text);
      var top = ui.el('div', 'chip-top');
      var note = ui.el('input', 'chip-note');
      note.type = 'text'; note.value = w.note || ''; note.spellcheck = false; note.maxLength = 5;
      note.setAttribute('aria-label', 'Note for ' + w.text);
      var opt = ui.el('button', 'chip-opt', '\u22ef');
      opt.type = 'button'; opt.title = 'Word options'; opt.setAttribute('aria-label', 'Options for ' + w.text);
      top.appendChild(note); top.appendChild(opt);
      var ph = ui.el('input', 'chip-ph');
      ph.type = 'text'; ph.spellcheck = false;
      var auto = autoPh(w.text);
      ph.placeholder = auto || '(auto)';
      ph.value = w.ph || '';
      if (w.ph) ph.classList.add('custom');
      ph.title = w.ph ? 'Custom phonemes (clear to use automatic: ' + auto + ')' : 'Phonemes (automatic). Type to override.';
      ph.setAttribute('aria-label', 'Phonemes for ' + w.text);
      ph.size = Math.max(6, Math.min(22, (w.ph || auto || '').length + 1));
      c.appendChild(word); c.appendChild(top); c.appendChild(ph);
      var flags = [];
      if (w.vib) flags.push('VIB');
      if (w.accent) flags.push('ACC');
      if (w.glide != null) flags.push('GL');
      if (w.len && w.len !== 1) flags.push(String(w.len) + '\u2669');
      if (flags.length) {
        var fl = ui.el('div', 'chip-flags');
        flags.forEach(function (f) { fl.appendChild(ui.el('span', null, f)); });
        c.appendChild(fl);
      }
      bindChip(c, i, note, ph, opt);
      chipEls.push(c);
      frag.appendChild(c);
      if (w.brk && i < ws.length - 1) frag.appendChild(ui.el('div', 'phrase-break'));
    });
    chipsEl.appendChild(frag);
    if (chipEls[ed.selected]) chipEls[ed.selected].classList.add('sel');
    ed._perfKey = null;
    ed.setPerf(ed.cursor, ed.sounding);
    restoreFocus(focusInfo);
  };

  function captureFocus() {
    var a = document.activeElement;
    if (!a || !chipsEl.contains(a)) return null;
    var c = a.closest('.chip'); if (!c) return null;
    return { i: +c.dataset.i, cls: a.classList.contains('chip-note') ? '.chip-note' : a.classList.contains('chip-ph') ? '.chip-ph' : null, s: a.selectionStart, e: a.selectionEnd };
  }
  function restoreFocus(f) {
    if (!f || !chipEls[f.i]) return;
    var el = f.cls ? chipEls[f.i].querySelector(f.cls) : chipEls[f.i];
    if (!el) return;
    el.focus({ preventScroll: true });
    if (f.cls && f.s != null) { try { el.setSelectionRange(f.s, f.e); } catch (e) { /* ignore */ } }
  }

  function bindChip(c, i, note, ph, opt) {
    note.addEventListener('focus', function () { ed.select(i, false); setTimeout(function () { note.select(); }, 0); });
    note.addEventListener('input', function () { note.classList.toggle('bad', !!note.value.trim() && ui.normNote(note.value) == null); });
    function commitNote() {
      var v = note.value.trim(), w = words()[i];
      if (!w) return;
      if (!v || ui.normNote(v) == null) { note.value = w.note; note.classList.remove('bad'); return; }
      if (ui.normNote(v) !== w.note) ed.setNote(i, v); else note.value = w.note;
    }
    note.addEventListener('change', commitNote);
    note.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commitNote(); c.focus({ preventScroll: true }); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); note.value = (words()[i] || {}).note || ''; note.classList.remove('bad'); c.focus({ preventScroll: true }); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault(); e.stopPropagation();
        ed.nudge(i, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1));
      } else if (e.key === 'Tab' && !e.shiftKey) {
        // Tab walks from note to note
        var nx = chipEls[i + 1] && chipEls[i + 1].querySelector('.chip-note');
        if (nx) { e.preventDefault(); commitNote(); nx.focus(); }
      }
    });
    ph.addEventListener('focus', function () { ed.select(i, false); if (!ph.value) { ph.value = ph.placeholder === '(auto)' ? '' : ph.placeholder; ph.select(); } });
    ph.addEventListener('blur', function () {
      var w = words()[i]; if (!w) return;
      var v = ph.value.trim().toUpperCase();
      if (!v || v === autoPh(w.text)) { if (w.ph) ed.setPh(i, ''); else ph.value = ''; }
      else if (v !== w.ph) ed.setPh(i, v);
    });
    ph.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); c.focus({ preventScroll: true }); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ph.value = (words()[i] || {}).ph || ''; c.focus({ preventScroll: true }); }
    });
    opt.addEventListener('click', function (e) { e.stopPropagation(); ed.select(i, false); ed.openPopover(i, opt); });
  }

  // Highlight the sounding word and the next one to sing. Cheap: only touches classes on change.
  ed.setPerf = function (cursor, sounding) {
    var key = cursor + ':' + sounding + ':' + chipEls.length;
    if (key === ed._perfKey) return;
    var movedCursor = cursor !== ed.cursor;
    ed._perfKey = key; ed.cursor = cursor; ed.sounding = sounding;
    for (var i = 0; i < chipEls.length; i++) {
      var cl = chipEls[i].classList;
      cl.toggle('singing', i === sounding);
      cl.toggle('next', i === cursor && i !== sounding);
      cl.toggle('done', cursor >= 0 && i < cursor && i !== sounding);
    }
    var focusC = chipEls[sounding >= 0 ? sounding : cursor];
    if (movedCursor && focusC) scrollIntoView(focusC);
  };

  // ---- options popover ----
  ed.openPopover = function (i, anchor) {
    var w = words()[i]; if (!w) return;
    if (!popEl.hidden && popEl._i === i) { ed.closePopover(); return; }
    popEl._i = i;
    popEl.innerHTML = '';
    popEl.appendChild(ui.el('h4', null, 'WORD \u201c' + w.text + '\u201d'));
    function row(label, input) { var r = ui.el('label', 'prow'); r.appendChild(ui.el('span', null, label)); r.appendChild(input); popEl.appendChild(r); return input; }
    function num(val, min, max, step, ph) { var x = ui.el('input', 'field num'); x.type = 'number'; x.min = min; x.max = max; x.step = step; x.placeholder = ph || ''; x.value = val == null ? '' : val; return x; }
    function chk(val) { var x = ui.el('input'); x.type = 'checkbox'; x.checked = !!val; return x; }
    var gl = row('Glide in (ms)', num(w.glide, 0, 1000, 5, 'knob'));
    var ln = row('Length (beats)', num(w.len == null ? 1 : w.len, 0.25, 16, 0.25));
    var vb = row('Vibrato on', chk(w.vib));
    var ac = row('Accent', chk(w.accent));
    var br = row('Phrase break after', chk(w.brk));
    gl.title = 'Empty = use the Glide knob';
    gl.addEventListener('change', function () { var v = gl.value.trim(); edit(i, function (x) { x.glide = v === '' ? null : ui.clamp(+v || 0, 0, 1000); }); });
    ln.addEventListener('change', function () { edit(i, function (x) { x.len = ui.clamp(+ln.value || 1, 0.25, 16); }); });
    vb.addEventListener('change', function () { edit(i, function (x) { x.vib = vb.checked; }); });
    ac.addEventListener('change', function () { edit(i, function (x) { x.accent = ac.checked; }); });
    br.addEventListener('change', function () { edit(i, function (x) { x.brk = br.checked; }); var s = ui.song(); if (s) ed.setLyricsText(s); });
    [gl, ln].forEach(function (x) { x.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); x.blur(); if (e.key === 'Escape') ed.closePopover(); } }); });
    var btns = ui.el('div', 'pbtns');
    var fb = ui.el('button', 'btn btn-small', 'Fill \u2192'); fb.type = 'button'; fb.title = 'Set every following word to ' + w.note;
    fb.addEventListener('click', function () { ed.fill(i); });
    var cb = ui.el('button', 'btn btn-small', 'Close'); cb.type = 'button';
    cb.addEventListener('click', function () { ed.closePopover(); });
    btns.appendChild(fb); btns.appendChild(cb); popEl.appendChild(btns);
    popEl.hidden = false;
    var r = anchor.getBoundingClientRect(), pw = popEl.offsetWidth, ph = popEl.offsetHeight;
    var x = Math.min(window.innerWidth - pw - 8, Math.max(8, r.left - pw / 2 + r.width / 2));
    var y = r.top - ph - 6; if (y < 8) y = r.bottom + 6;
    popEl.style.left = x + 'px'; popEl.style.top = y + 'px';
    anchor.classList.add('on');
  };
  ed.closePopover = function () {
    popEl.hidden = true; popEl._i = -1;
    var on = chipsEl.querySelector('.chip-opt.on'); if (on) on.classList.remove('on');
  };
  ed.popoverIndex = function () { return popEl.hidden ? -1 : popEl._i; };
})();
