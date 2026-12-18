// End-to-end in Chromium: real key events drive WP.perform (repeat ignored, text fields ignored, Esc/Enter
// leave the editor), and WP.debug.render of the starter song hits each word's note and X adds vibrato.
const { open, check } = require('./lib');

module.exports = async function () {
  const app = await open();
  const { page, errors } = app;
  try {
    await page.waitForFunction(() => WP.perform && WP.perform.song && WP.debug.render);
    // ---- keys ----
    let st = await page.evaluate(() => { WP.perform.keyDown('Escape'); WP.perform.keyDown('Home'); return WP.debug.state(); });
    check(st.index === 0 && st.phase === 'idle', 'starts at word 0: ' + JSON.stringify(st));
    await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
    await page.keyboard.down('z');
    st = await page.evaluate(() => WP.debug.state());
    check(st.index === 1 && st.phase === 'hold' && st.word === 'oh', 'Z down sings word 0: ' + JSON.stringify(st));
    // auto-repeat keydowns must not advance
    await page.keyboard.down('z'); await page.keyboard.down('z');
    st = await page.evaluate(() => WP.debug.state());
    check(st.index === 1, 'key repeat ignored: ' + st.index);
    await page.keyboard.up('z');
    st = await page.evaluate(() => WP.debug.state());
    check(st.phase === 'release' && !st.zHeld, 'Z up releases: ' + st.phase);
    // the fade after the coda is queued and must go out on its own (live timer), not wait for the next key
    await page.waitForTimeout(400);
    st = await page.evaluate(() => WP.debug.state());
    check(st.pending === 0 && st.phase === 'idle', 'release fade sent by the live timer: ' + JSON.stringify(st));
    await page.keyboard.press('z'); await page.keyboard.press('z');
    st = await page.evaluate(() => WP.debug.state());
    check(st.index === 3, 'two taps: ' + st.index);
    await page.keyboard.press('Backspace');
    st = await page.evaluate(() => WP.debug.state());
    check(st.index === 2, 'backspace: ' + st.index);
    await page.keyboard.down('x');
    st = await page.evaluate(() => WP.debug.state());
    check(st.xHeld && st.vib, 'X held: vibrato');
    await page.keyboard.up('x');
    await page.keyboard.press('Home');
    st = await page.evaluate(() => WP.debug.state());
    check(st.index === 0 && !st.xHeld, 'home: ' + st.index);
    // text fields swallow keys; Esc leaves the field
    await page.evaluate(() => { const t = document.createElement('textarea'); t.id = 'perf-test-ta'; document.body.appendChild(t); t.focus(); });
    await page.keyboard.press('z'); await page.keyboard.press('Backspace');
    st = await page.evaluate(() => WP.debug.state());
    check(st.index === 0 && st.phase !== 'hold', 'typing in a text field does not perform: ' + st.index);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(30);
    const focused = await page.evaluate(() => document.activeElement && document.activeElement.id);
    check(focused !== 'perf-test-ta', 'Esc leaves the text field');
    await page.keyboard.press('z');
    st = await page.evaluate(() => WP.debug.state());
    check(st.index === 1, 'Z works after leaving the field: ' + st.index);
    await page.evaluate(() => { document.getElementById('perf-test-ta').remove(); WP.perform.keyDown('Escape'); WP.perform.keyDown('Home'); });

    // ---- sound: first phrase of the starter song through the preview script ----
    const res = await page.evaluate(async () => {
      WP.debug.seed(1);
      const song = WP.song.starter();
      const script = WP.preview.script(song, { to: 7 });
      const r = await WP.debug.render(song, script);
      const f0 = Array.from(r.f0), rms = Array.from(r.rms);
      let bad = 0, maxJump = 0;
      for (let i = 0; i < r.samples.length; i++) {
        const v = r.samples[i]; if (!isFinite(v)) bad++;
        if (i) maxJump = Math.max(maxJump, Math.abs(v - r.samples[i - 1]));
      }
      // per word: median f0 (cents from the note) over the steady part of the held vowel
      const words = [];
      for (let w = 0; w < 7; w++) {
        const on = script[w * 2].t, off = script[w * 2 + 1].t;
        const a = on + Math.min(0.25, (off - on) * 0.45), b = off - 0.02;
        const target = WP.noteToHz(song.words[w].note);
        const c = [];
        for (let f = Math.ceil(a * 100); f < b * 100; f++) if (f0[f] > 0) c.push(1200 * Math.log2(f0[f] / target));
        c.sort((x, y) => x - y);
        words.push({ text: song.words[w].text, note: song.words[w].note, n: c.length, cents: c.length ? +c[c.length >> 1].toFixed(1) : null });
      }
      return { words, bad, maxJump, len: r.samples.length, rate: r.rate, peak: Math.max(...rms), events: r.events.length };
    });
    check(res.bad === 0, 'no NaN samples');
    check(res.peak > 0.01, 'audible: rms peak ' + res.peak);
    for (const w of res.words) check(w.n >= 3 && Math.abs(w.cents) <= 10, 'pitch of "' + w.text + '" ' + w.note + ': ' + JSON.stringify(w));

    // ---- vibrato: X raises pitch variance on a held note ----
    const vib = await page.evaluate(async () => {
      const song = { version: 1, title: 'v', tempo: 90, settings: { vibDepth: 35, vibRate: 5.5 }, words: [{ text: 'ah', note: 'A3' }] };
      const spread = async (script) => {
        const r = await WP.debug.render(song, script);
        const c = []; for (let f = 80; f < 180; f++) if (r.f0[f] > 0) c.push(1200 * Math.log2(r.f0[f] / 220));
        const m = c.reduce((s, v) => s + v, 0) / c.length;
        return Math.sqrt(c.reduce((s, v) => s + (v - m) * (v - m), 0) / c.length);
      };
      const plain = await spread([{ t: 0, key: 'KeyZ', down: true }, { t: 2, key: 'KeyZ', down: false }]);
      const withX = await spread([{ t: 0, key: 'KeyZ', down: true }, { t: 0.3, key: 'KeyX', down: true }, { t: 2, key: 'KeyZ', down: false }, { t: 2, key: 'KeyX', down: false }]);
      return { plain, withX };
    });
    check(vib.withX > vib.plain + 10 && vib.withX > 12 && vib.withX < 45, 'vibrato spread (cents sd) ' + JSON.stringify(vib));
    check(!errors.length, 'page errors: ' + errors.join(' | '));
    module.exports.last = { res, vib };
  } finally { await app.close(); }
};
