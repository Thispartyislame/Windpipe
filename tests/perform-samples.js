// Sample songs (js/perform/samples.js): the list, fresh valid songs, Daisy Bell's 51 syllable steps and
// melody, the 2001-style winding-down version, and pitch of Daisy's first line through the preview script.
const { open, check, ROOT } = require('./lib');
const path = require('path');

const DAISY_NOTES = [
  'E4 C#4 A3 E3 F#3 G#3 A3 F#3 A3 E3',
  'B3 E4 C#4 A3 F#3 G#3 A3 B3 C#4 B3',
  'C#4 D4 C#4 B3 E4 C#4 B3 A3',
  'B3 C#4 A3 F#3 A3 F#3 E3',
  'E3 A3 C#4 B3 E3 A3 C#4 B3',
  'C#4 D4 E4 C#4 A3 B3 E3 A3'
].join(' ').split(' ');
const DAISY_LENS = [3, 3, 3, 3, 1, 1, 1, 2, 1, 6, 3, 3, 3, 3, 1, 1, 1, 2, 1, 6, 1, 1, 1, 2, 1, 3, 2, 4,
  1, 1, 1, 2, 1, 3, 6, 1, 1, 1, 3, 1, 1, 1, 3, 1, 1, 1, 2, 1, 3, 3, 6];

module.exports = async function () {
  const app = await open();
  const { page, errors } = app;
  try {
    if (!(await page.evaluate(() => !!(WP.song && WP.song.SAMPLES)))) {
      await page.addScriptTag({ path: path.join(ROOT, 'js/perform/samples.js') });
    }
    const info = await page.evaluate(() => {
      const S = WP.song;
      const ids = S.SAMPLES.map(s => s.id);
      const out = { ids, titles: S.SAMPLES.map(s => s.title), credits: S.SAMPLES.map(s => s.credit), none: S.sample('nope') };
      const songs = {};
      for (const id of ids) {
        const a = S.sample(id), b = S.sample(id);
        a.words[0].note = 'C1';
        const rt = S.validate(JSON.stringify(b));
        songs[id] = {
          fresh: a !== b && b.words[0].note !== 'C1',
          valid: rt.ok && JSON.stringify(rt.song) === JSON.stringify(b),
          title: b.title, tempo: b.tempo, settings: b.settings,
          words: b.words.map(w => ({ text: w.text, ph: w.ph, note: w.note, len: w.len, vib: w.vib, glide: w.glide, brk: w.brk }))
        };
      }
      out.songs = songs;
      const fl = S.fromLyrics(S.DAISY_LYRICS).words;
      out.lyricSteps = fl.map(w => w.text + (w.brk ? '|' : ''));
      out.checkPh = songs['daisy-bell'].words.filter(w => w.ph && !WP.speech.checkPhonemes(w.ph).ok).map(w => w.text);
      return out;
    });
    check(info.ids.join() === 'starter,daisy-bell,daisy-2001', 'sample ids: ' + info.ids);
    check(info.none === null, 'unknown sample -> null');
    check(info.titles[1] === 'Daisy Bell (Bicycle Built for Two)' && /Dacre, 1892/.test(info.credits[1]), 'daisy title/credit');
    for (const id of info.ids) {
      check(info.songs[id].fresh, id + ': each call returns a new object');
      check(info.songs[id].valid, id + ': round-trips through validate');
    }
    const d = info.songs['daisy-bell'], d2 = info.songs['daisy-2001'];
    check(d.words.length === 51 && d2.words.length === 51, 'daisy steps: ' + d.words.length + '/' + d2.words.length);
    check(info.lyricSteps.length === 51 && info.lyricSteps.join(' ') === d.words.map(w => w.text + (w.brk ? '|' : '')).join(' '),
      'fromLyrics(DAISY_LYRICS) gives the same steps: ' + info.lyricSteps.join(' '));
    check(d.words.map(w => w.note).join(' ') === DAISY_NOTES.join(' '), 'daisy notes: ' + d.words.map(w => w.note).join(' '));
    check(d.words.map(w => w.len).join() === DAISY_LENS.join(), 'daisy lens');
    check(d.words.filter(w => w.vib).map(w => w.text).join(' ') === 'do you riage, riage, two', 'daisy vib flags');
    check(d.tempo === 140 && d.settings.glide === 80, 'daisy tempo/glide');
    check(!info.checkPh.length, 'ph overrides valid: ' + info.checkPh);
    // 2001 version
    const m = n => {
      const r = /^([A-G]#?)(-?\d)$/.exec(n); const i = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].indexOf(r[1]);
      return 12 * (+r[2] + 1) + i;
    };
    check(d2.title === 'Daisy Bell (2001: winding down)' && /2001: A Space Odyssey/.test(info.credits[2]), '2001 title/credit');
    check(d2.tempo === 100 && d2.settings.vibDepth === 0 && d2.settings.tractSize > 1 && d2.words.every(w => !w.vib), '2001 plain voice');
    check(d2.words.every(w => m(w.note) >= 33 && m(w.note) <= 84), '2001 notes within A1..C6');
    check(m(d2.words[50].note) < m(d2.words[35].note), '2001 last word lower than the first of line 5');
    const last = d2.words.slice(43), base = d.words.slice(43);
    const ratio = last.map((w, i) => w.len / base[i].len);
    check(ratio.every((r, i) => i === 0 || r > ratio[i - 1]) && ratio[7] > 2 && ratio[7] < 3.2, '2001 lens grow over the last line: ' + ratio);
    check(d2.words.slice(0, 28).every((w, i) => w.len === d.words[i].len && w.note === d.words[i].note), '2001 first lines unchanged');
    check(d2.words[50].glide >= 150, '2001 last word slides in');

    // ---- sound: Daisy's first line through the preview script ----
    const res = await page.evaluate(async () => {
      WP.debug.seed(1);
      const song = WP.song.sample('daisy-bell');
      const script = WP.preview.script(song, { to: 10 });
      const r = await WP.debug.render(song, script);
      const f0 = Array.from(r.f0);
      let bad = 0;
      for (let i = 0; i < r.samples.length; i++) if (!isFinite(r.samples[i])) bad++;
      const words = [];
      for (let w = 0; w < 10; w++) {
        const on = script[w * 2].t, off = script[w * 2 + 1].t;
        const a = on + Math.min(0.25, (off - on) * 0.45), b = off - 0.02;
        const target = WP.noteToHz(song.words[w].note);
        const c = [];
        for (let f = Math.ceil(a * 100); f < b * 100; f++) if (f0[f] > 0) c.push(1200 * Math.log2(f0[f] / target));
        c.sort((x, y) => x - y);
        words.push({ text: song.words[w].text, note: song.words[w].note, n: c.length, cents: c.length ? +c[c.length >> 1].toFixed(1) : null });
      }
      return { words, bad };
    });
    check(res.bad === 0, 'no NaN samples');
    for (const w of res.words) check(w.n >= 3 && Math.abs(w.cents) <= 10, 'daisy pitch of "' + w.text + '" ' + w.note + ': ' + JSON.stringify(w));
    check(!errors.length, 'page errors: ' + errors.join(' | '));
    module.exports.last = res;
  } finally { await app.close(); }
};
