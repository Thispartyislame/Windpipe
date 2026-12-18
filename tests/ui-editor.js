// Word editor: lyrics -> chips (phrase breaks), note entry by typing / arrow keys (Shift = octave) / piano
// click, Fill, the options popover, phoneme override, and typing in chip fields never reaches the performer.
// Also: after Enter in a note box Z sings (focus goes back to the live chip), note/option edits update only
// their chip (no rebuild, fast on 240 words), start-from-word (double-click, Shift+Enter, popover), Z is
// blocked while a dialog is open, unknown phoneme tokens are marked, notes outside C1..C6 are rejected.
const { open, check } = require('./lib');

module.exports = async function () {
  const app = await open({ viewport: { width: 1280, height: 720 } });
  const { page, errors } = app;
  try {
    await page.waitForFunction(() => WP.ui && WP.ui.ready);
    const words = () => page.evaluate(() => WP.perform.song.words.map(w => ({ text: w.text, note: w.note, ph: w.ph, brk: w.brk, vib: w.vib, accent: w.accent, glide: w.glide, len: w.len })));
    const chips = () => page.evaluate(() => [...document.querySelectorAll('#chips .chip')].map(c => ({
      word: c.querySelector('.chip-word').textContent, note: c.querySelector('.chip-note').value, ph: c.querySelector('.chip-ph').value || c.querySelector('.chip-ph').placeholder
    })));
    // count perform events so we can prove chip typing never triggers the performer
    await page.evaluate(() => { window.__perf = 0; WP.on('perform', () => window.__perf++); });

    // ---- lyrics -> chips ----
    await page.fill('#lyrics', 'hello bright world\nsing it / again');
    await page.waitForFunction(() => WP.perform.song.words.length === 6, null, { timeout: 3000 });
    let ws = await words(), cs = await chips();
    check(cs.length === ws.length, `chips match words: ${cs.length} vs ${ws.length}`);
    check(ws.length === 6 && ws[0].text === 'hello' && ws[5].text === 'again', 'words: ' + ws.map(w => w.text).join(','));
    check(ws[2].brk && ws[4].brk && !ws[5].brk && !ws[3].brk, 'phrase breaks after "world" and "it": ' + ws.map(w => w.brk ? 1 : 0).join(''));
    const breaks = await page.evaluate(() => document.querySelectorAll('#chips .phrase-break').length);
    check(breaks === 2, 'phrase breaks shown: ' + breaks);
    check(cs[0].ph && /HH/.test(cs[0].ph), 'auto phonemes shown for hello: ' + cs[0].ph);

    // ---- type a note (the 'z' / backspace-free typing must not trigger the performer) ----
    const idx0 = await page.evaluate(() => WP.perform.index);
    const note = page.locator('#chips .chip').nth(1).locator('.chip-note');
    await note.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('F#3');
    await page.keyboard.press('Enter');
    ws = await words();
    check(ws[1].note === 'F#3', 'typed note F#3: ' + ws[1].note);
    await note.click(); await page.keyboard.press('Control+A');
    await page.keyboard.type('Bb2'); await page.keyboard.press('Enter');
    ws = await words();
    check(ws[1].note === 'A#2', 'typed Bb2 stored as A#2: ' + ws[1].note);
    // invalid note is rejected, old one kept
    await note.click(); await page.keyboard.press('Control+A');
    await page.keyboard.type('zz9'); await page.keyboard.press('Enter');
    ws = await words();
    check(ws[1].note === 'A#2', 'invalid note rejected: ' + ws[1].note);
    // out of the singable range (C1..C6): marked while typing, rejected on Enter
    for (const bad of ['C7', 'B0']) {
      await note.click(); await page.keyboard.press('Control+A'); await page.keyboard.type(bad);
      const marked = await note.evaluate(e => e.classList.contains('bad'));
      check(marked, `${bad} marked invalid while typing`);
      await page.keyboard.press('Enter');
      ws = await words();
      check(ws[1].note === 'A#2', `${bad} rejected: ` + ws[1].note);
    }
    for (const ok of ['C6', 'C1']) {
      await note.click(); await page.keyboard.press('Control+A'); await page.keyboard.type(ok); await page.keyboard.press('Enter');
      ws = await words();
      check(ws[1].note === ok, `${ok} (range edge) accepted: ` + ws[1].note);
    }
    // nudging clamps to the range
    const edge = await page.evaluate(() => { const E = WP.ui.editor; E.setNote(1, 'B5'); E.nudge(1, 12); const hi = WP.perform.song.words[1].note;
      E.setNote(1, 'D1'); E.nudge(1, -12); const lo = WP.perform.song.words[1].note;
      WP.ui.piano.fitSong(WP.perform.song); return { hi, lo, plo: WP.ui.piano.lo, phi: WP.ui.piano.hi, min: WP.NOTE_MIN, max: WP.NOTE_MAX }; });
    check(edge.hi === 'C6' && edge.lo === 'C1', 'nudge clamps to C1..C6: ' + JSON.stringify(edge));
    check(edge.plo >= edge.min && edge.phi <= edge.max, 'piano shows only the singable range: ' + JSON.stringify(edge));
    await page.evaluate(() => WP.ui.editor.setNote(1, 'A#2'));

    // ---- typing in the phoneme field: z, x, Backspace, Home stay in the field ----
    const ph = page.locator('#chips .chip').nth(2).locator('.chip-ph');
    await ph.click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('W ER1 L D Z X');
    await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    ws = await words();
    check(ws[2].ph === 'W ER1 L D Z', 'custom phonemes saved: ' + ws[2].ph);
    // lyrics box typing with z / x
    await page.click('#lyrics');
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' zx');
    await page.keyboard.press('Escape');
    const perfAfter = await page.evaluate(() => ({ n: window.__perf, idx: WP.perform.index }));
    check(perfAfter.n === 0 && perfAfter.idx === idx0, 'typing in fields never triggers the performer: ' + JSON.stringify(perfAfter));
    await page.waitForFunction(() => WP.perform.song.words.length === 7, null, { timeout: 3000 });
    ws = await words();
    check(ws[1].note === 'A#2' && ws[2].ph === 'W ER1 L D Z', 'editing lyrics keeps notes and phonemes of unchanged words');
    // clearing the phoneme field returns to automatic
    await ph.click(); await page.keyboard.press('Control+A'); await page.keyboard.press('Delete'); await page.keyboard.press('Enter');
    ws = await words();
    check(ws[2].ph === null, 'cleared phonemes -> automatic: ' + ws[2].ph);

    // ---- arrow keys on the selected chip ----
    await page.locator('#chips .chip').nth(0).locator('.chip-word').click();
    let before = (await words())[0].note;
    const midi = n => page.evaluate(n => WP.noteToMidi(n), n);
    await page.keyboard.press('ArrowUp');
    let after = (await words())[0].note;
    check((await midi(after)) === (await midi(before)) + 1, `ArrowUp = +1 semitone: ${before} -> ${after}`);
    await page.keyboard.press('Shift+ArrowDown');
    let after2 = (await words())[0].note;
    check((await midi(after2)) === (await midi(after)) - 12, `Shift+ArrowDown = -1 octave: ${after} -> ${after2}`);
    await page.keyboard.press('ArrowRight');
    check((await page.evaluate(() => WP.ui.editor.selected)) === 1, 'ArrowRight selects the next word');

    // ---- piano click sets the selected word's note ----
    const target = await page.evaluate(() => {
      const cv = document.getElementById('pianoCanvas'), r = cv.getBoundingClientRect();
      const k = WP.ui.piano.keyRect(WP.noteToMidi('E4'), r.width, r.height);
      return { x: r.left + k.x + k.w / 2, y: r.top + r.height - 8 };
    });
    await page.mouse.click(target.x, target.y);
    ws = await words();
    check(ws[1].note === 'E4', 'piano click sets E4: ' + ws[1].note);
    const blk = await page.evaluate(() => {
      const cv = document.getElementById('pianoCanvas'), r = cv.getBoundingClientRect();
      const k = WP.ui.piano.keyRect(WP.noteToMidi('C#4'), r.width, r.height);
      return { x: r.left + k.x + k.w / 2, y: r.top + 6 };
    });
    await page.mouse.click(blk.x, blk.y);
    ws = await words();
    check(ws[1].note === 'C#4', 'piano black key sets C#4: ' + ws[1].note);

    // ---- Fill ----
    await page.click('#btnFill');
    ws = await words();
    check(ws.slice(1).every(w => w.note === 'C#4') && ws[0].note !== 'C#4', 'Fill sets following words: ' + ws.map(w => w.note).join(','));

    // ---- options popover ----
    await page.locator('#chips .chip').nth(3).locator('.chip-opt').click();
    check(await page.isVisible('#popover'), 'popover opens');
    await page.locator('#popover input[type=checkbox]').nth(0).check();   // vibrato
    await page.locator('#popover input[type=checkbox]').nth(1).check();   // accent
    const gl = page.locator('#popover input[type=number]').nth(0);
    await gl.fill('120'); await gl.press('Enter');
    const ln = page.locator('#popover input[type=number]').nth(1);
    await ln.fill('2'); await ln.press('Enter');
    ws = await words();
    check(ws[3].vib && ws[3].accent && ws[3].glide === 120 && ws[3].len === 2, 'options saved: ' + JSON.stringify(ws[3]));
    const flags = await page.locator('#chips .chip').nth(3).locator('.chip-flags').textContent();
    check(/VIB/.test(flags) && /ACC/.test(flags), 'chip shows option flags: ' + flags);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 300);
    check(!(await page.isVisible('#popover')), 'popover closes');

    // ---- performance highlight and the large "next" word ----
    await page.evaluate(() => { document.activeElement && document.activeElement.blur(); WP.perform.keyDown('Home'); });
    await page.keyboard.down('z');
    await page.waitForTimeout(80);
    const hl = await page.evaluate(() => ({
      singing: [...document.querySelectorAll('#chips .chip')].findIndex(c => c.classList.contains('singing')),
      next: [...document.querySelectorAll('#chips .chip')].findIndex(c => c.classList.contains('next')),
      hudNext: document.getElementById('hudNext').textContent, hudNow: document.getElementById('hudNow').textContent
    }));
    await page.keyboard.up('z');
    check(hl.singing === 0 && hl.next === 1, 'sounding and next chips highlighted: ' + JSON.stringify(hl));
    check(/hello/.test(hl.hudNow) && hl.hudNext === ws[1].text, 'HUD shows now/next: ' + JSON.stringify(hl));

    await focusAndStart(page);
    await partialUpdates(page);

    check(errors.length === 0, 'page errors: ' + errors.join(' | '));
  } finally { await app.close(); }
};

const active = page => page.evaluate(() => {
  const a = document.activeElement;
  return { chip: a.classList.contains('chip'), i: a.dataset ? +a.dataset.i : -1, connected: a.isConnected, idx: WP.perform.index, el: a.tagName + '.' + a.className, val: a.value };
});
async function tapZ(page) { await page.keyboard.down('z'); await page.waitForTimeout(40); await page.keyboard.up('z'); await page.waitForTimeout(40); }

async function focusAndStart(page) {
  await page.evaluate(() => { WP.perform.keyDown('Escape'); WP.perform.keyUp('Escape'); WP.perform.keyDown('Home'); WP.perform.keyUp('Home'); });
  // ---- Enter in a note box -> focus on the (live) chip -> Z sings ----
  const note = page.locator('#chips .chip').nth(2).locator('.chip-note');
  await note.click(); await page.keyboard.press('Control+A'); await page.keyboard.type('G3'); await page.keyboard.press('Enter');
  let a = await active(page);
  check(a.chip && a.i === 2 && a.connected, 'Enter in a note box focuses its chip: ' + JSON.stringify(a));
  const i0 = a.idx;
  await tapZ(page);
  a = await active(page);
  check(a.idx === i0 + 1, `Z after a note edit sings (index ${i0} -> ${a.idx})`);
  check((await page.evaluate(() => WP.perform.song.words[2].note)) === 'G3', 'note G3 saved');
  // chip -> Enter -> type -> Enter -> Z
  await page.evaluate(() => WP.ui.editor.select(3, true));
  await page.keyboard.press('Enter');
  check((await page.evaluate(() => document.activeElement.classList.contains('chip-note'))), 'Enter on a chip edits its note');
  await page.keyboard.type('D3'); await page.keyboard.press('Enter');
  a = await active(page);
  check(a.chip && a.i === 3, 'second Enter returns to the chip: ' + JSON.stringify(a));
  const i1 = a.idx; await tapZ(page);
  check((await active(page)).idx === i1 + 1, 'Z sings after chip -> Enter -> type -> Enter');
  // Enter in a phoneme box also returns to the chip
  await page.locator('#chips .chip').nth(4).locator('.chip-ph').click();
  await page.keyboard.press('Enter');
  a = await active(page);
  check(a.chip && a.i === 4, 'Enter in a phoneme box focuses its chip: ' + JSON.stringify(a));

  // ---- start from a chosen word ----
  await page.locator('#chips .chip').nth(5).locator('.chip-word').dblclick();
  a = await active(page);
  check(a.idx === 5 && a.chip && a.i === 5, 'double-click a chip: next word = 5 ' + JSON.stringify(a));
  await page.waitForTimeout(40);
  check((await page.evaluate(() => document.querySelectorAll('#chips .chip')[5].classList.contains('next'))), 'chip 5 marked NEXT');
  await page.evaluate(() => WP.ui.editor.select(1, true));
  await page.keyboard.press('Shift+Enter');
  check((await active(page)).idx === 1, 'Shift+Enter on a chip: next word = 1');
  await page.locator('#chips .chip').nth(3).locator('.chip-opt').click();
  await page.locator('#popover button', { hasText: 'Start here' }).click();
  a = await active(page);
  check(a.idx === 3 && !(await page.isVisible('#popover')), 'popover Start here: next word = 3 ' + JSON.stringify(a));
  const i2 = a.idx; await tapZ(page);
  const cur = await page.evaluate(() => WP.perform.current);
  check(cur === 3 && (await active(page)).idx === i2 + 1, 'Z then sings the chosen word: current ' + cur);

  // ---- dialogs block performance keys; Esc closes them ----
  for (const btn of ['#btnHelp', '#btnKeys']) {
    await page.click(btn);
    const before = await page.evaluate(() => ({ idx: WP.perform.index, n: window.__perf }));
    await tapZ(page);
    await page.keyboard.down('x'); await page.keyboard.up('x');
    const after = await page.evaluate(() => ({ idx: WP.perform.index, n: window.__perf }));
    check(after.idx === before.idx && after.n === before.n, `${btn}: Z/X do nothing while the dialog is open ${JSON.stringify([before, after])}`);
    await page.keyboard.press('Escape');
    check(!(await page.isVisible(btn === '#btnHelp' ? '#helpOverlay' : '#keysOverlay')), `${btn}: Esc closes the dialog`);
  }

  // ---- unknown phoneme tokens are marked, not silently dropped ----
  if (await page.evaluate(() => typeof (WP.speech && WP.speech.checkPhonemes) === 'function')) {
    const ph = page.locator('#chips .chip').nth(2).locator('.chip-ph');
    await ph.click(); await page.keyboard.press('Control+A'); await page.keyboard.type('S QQ IH1 NG');
    let m = await ph.evaluate(e => ({ bad: e.classList.contains('bad'), title: e.title }));
    check(m.bad && /QQ/.test(m.title), 'typing an unknown phoneme marks the field: ' + JSON.stringify(m));
    await page.keyboard.press('Enter');
    m = await ph.evaluate(e => ({ bad: e.classList.contains('bad'), title: e.title, v: e.value }));
    const stored = await page.evaluate(() => WP.perform.song.words[2].ph);
    check(m.bad && /QQ/.test(m.title) && /QQ/.test(stored), 'committed unknown token stays visible and marked: ' + JSON.stringify([m, stored]));
    await ph.click(); await page.keyboard.press('Control+A'); await page.keyboard.type('S IH1 NG'); await page.keyboard.press('Enter');
    m = await ph.evaluate(e => ({ bad: e.classList.contains('bad') }));
    check(!m.bad, 'valid phonemes clear the mark');
  } else console.log('  (WP.speech.checkPhonemes missing: phoneme marking not tested)');
}

// Note and option edits update only the affected chip: no rebuild, fast at 240 words.
async function partialUpdates(page) {
  const r = await page.evaluate(async () => {
    const t = Array.from({ length: 240 }, (_, i) => 'word' + (i % 17)).join(' ');
    WP.ui.editor.applyLyrics(t);
    const E = WP.ui.editor;
    E.select(100, true);
    const chip = document.querySelectorAll('#chips .chip')[100], other = document.querySelectorAll('#chips .chip')[7];
    const rb = E.rebuilds, times = [];
    for (let k = 0; k < 20; k++) {
      const t0 = performance.now();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k % 2 ? 'ArrowDown' : 'ArrowUp', bubbles: true }));
      document.body.offsetHeight; // force layout
      times.push(performance.now() - t0);
    }
    WP.ui.editor.setNote(100, 'C5');
    const p = WP.perform.song; p.words[100].vib = true; WP.ui.commitSong(p);
    const out = { rebuilds: E.rebuilds - rb, sameEl: document.querySelectorAll('#chips .chip')[100] === chip && other.isConnected,
      noteShown: chip.querySelector('.chip-note').value, flags: chip.querySelector('.chip-flags') && chip.querySelector('.chip-flags').textContent,
      avg: times.reduce((a, b) => a + b) / times.length, max: Math.max.apply(null, times), focused: document.activeElement === chip };
    // a structural change still rebuilds
    p.words[5].brk = true; WP.ui.commitSong(p);
    out.rebuildOnBreak = E.rebuilds - rb - out.rebuilds;
    return out;
  });
  console.log(`  note nudge at 240 words: avg ${r.avg.toFixed(2)} ms, max ${r.max.toFixed(2)} ms (sync, incl. layout)`);
  check(r.rebuilds === 0 && r.sameEl, 'note/option edits do not rebuild the chips: ' + JSON.stringify(r));
  check(r.noteShown === 'C5' && /VIB/.test(r.flags || ''), 'edited chip shows the new note and flags: ' + JSON.stringify(r));
  check(r.focused, 'the chip keeps focus through edits');
  check(r.avg < 8, `note nudge too slow at 240 words: ${r.avg.toFixed(2)} ms`);
  check(r.rebuildOnBreak === 1, 'phrase-break change rebuilds once: ' + r.rebuildOnBreak);
}
