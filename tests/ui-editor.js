// Word editor: lyrics -> chips (phrase breaks), note entry by typing / arrow keys (Shift = octave) / piano
// click, Fill, the options popover, phoneme override, and typing in chip fields never reaches the performer.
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

    check(errors.length === 0, 'page errors: ' + errors.join(' | '));
  } finally { await app.close(); }
};
