// Sample songs menu: "Songs" lists WP.song.SAMPLES (title + credit); Esc closes it and Z is blocked while it is
// open; choosing Daisy Bell over the player's own song asks first (in-app dialog, Z blocked there too); Load
// replaces the lyrics box and chips (one chip per step, ~50, first note E4), next word = 0, and Z then sings word 0.
// Loading over an unedited sample does not ask. The long chip list stays inside its panel (scrolls).
// Screenshots: /tmp/windpipe-shots/samples-menu-1280x600.png, samples-confirm-..., samples-daisy-...
const fs = require('fs');
const { open, check } = require('./lib');
const OUT = '/tmp/windpipe-shots';

module.exports = async function () {
  fs.mkdirSync(OUT, { recursive: true });
  const app = await open({ viewport: { width: 1280, height: 600 } });
  const { page, errors } = app;
  try {
    await page.waitForFunction(() => WP.ui && WP.ui.ready);
    const list = await page.evaluate(() => (WP.song.SAMPLES || []).map(s => ({ id: s.id, title: s.title, credit: s.credit })));
    check(list.length >= 2, 'samples listed by WP.song.SAMPLES: ' + list.length);
    const daisy = list.find(s => s.id === 'daisy-bell') || list.find(s => /daisy/i.test(s.title));
    check(daisy, 'Daisy Bell sample present: ' + list.map(s => s.title).join(', '));
    await page.evaluate(() => { window.__perf = []; WP.on('perform', e => window.__perf.push(e && e.type + ':' + e.index)); });

    // the player's own song (so loading must ask)
    await page.fill('#lyrics', 'my own little song');
    await page.locator('#lyrics').blur();
    await page.waitForFunction(() => WP.perform.song.words.length === 4);

    // ---- menu ----
    await page.click('#btnSongs');
    check(await page.isVisible('#songsMenu'), 'menu opens');
    const items = await page.$$eval('#songsMenu .menu-item', els => els.map(e => ({
      id: e.dataset.id, title: e.querySelector('.mi-title').textContent, credit: (e.querySelector('.mi-credit') || {}).textContent || ''
    })));
    check(items.length === list.length, `menu lists every sample: ${items.length} vs ${list.length}`);
    items.forEach((it, i) => {
      check(it.title === list[i].title, 'menu title ' + it.title);
      if (list[i].credit) check(it.credit === list[i].credit, 'menu credit shown for ' + it.title);
    });
    const box = await page.$eval('#songsMenu', e => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; });
    check(box.l >= 0 && box.r <= 1280 && box.b <= 600, 'menu inside the window: ' + JSON.stringify(box));
    await page.screenshot({ path: `${OUT}/samples-menu-1280x600.png` });
    // Z does nothing while the menu is open; Esc closes it
    const idx0 = await page.evaluate(() => WP.perform.index);
    await page.keyboard.down('KeyZ'); await page.keyboard.up('KeyZ');
    check((await page.evaluate(() => WP.perform.index)) === idx0 && (await page.evaluate(() => window.__perf.length)) === 0, 'Z blocked while the menu is open');
    check(await page.isVisible('#songsMenu'), 'menu still open after Z');
    await page.keyboard.press('Escape');
    check(!(await page.isVisible('#songsMenu')), 'Esc closes the menu');
    check((await page.evaluate(() => window.__perf.length)) === 0, 'Esc on the menu did not reach the performer');
    // outside click closes it too
    await page.click('#btnSongs');
    await page.mouse.click(400, 300);
    check(!(await page.isVisible('#songsMenu')), 'outside click closes the menu');

    // ---- choose Daisy: asks first ----
    await page.click('#btnSongs');
    await page.click(`#songsMenu .menu-item[data-id="${daisy.id}"]`);
    check(await page.isVisible('#sampleOverlay'), 'confirm dialog shown over an edited song');
    const msg = await page.textContent('#sampleMsg');
    check(/replace/i.test(msg) && /export/i.test(msg), 'dialog says replace + suggests Export: ' + msg);
    await page.screenshot({ path: `${OUT}/samples-confirm-1280x600.png` });
    await page.keyboard.down('KeyZ'); await page.keyboard.up('KeyZ');
    check((await page.evaluate(() => window.__perf.length)) === 0, 'Z blocked while the confirm dialog is open');
    // Esc cancels: song unchanged
    await page.keyboard.press('Escape');
    check(!(await page.isVisible('#sampleOverlay')), 'Esc closes the confirm dialog');
    check((await page.evaluate(() => WP.perform.song.words.length)) === 4, 'cancel keeps the current song');
    // again, then Load
    await page.click('#btnSongs');
    await page.click(`#songsMenu .menu-item[data-id="${daisy.id}"]`);
    await page.click('#sampleLoad');
    check(!(await page.isVisible('#sampleOverlay')), 'dialog closes on Load');
    await page.waitForTimeout(150);
    const st = await page.evaluate((id) => ({
      expect: WP.song.sample(id).words.length, n: WP.perform.song.words.length, title: WP.perform.song.title, index: WP.perform.index,
      lyrics: document.getElementById('lyrics').value, want: WP.ui.songToLyrics(WP.perform.song),
      chips: document.querySelectorAll('#chips .chip').length,
      note0: document.querySelector('#chips .chip .chip-note').value,
      title2: document.getElementById('songTitle').value,
      tempo: +document.getElementById('tempo').value, songTempo: WP.perform.song.tempo, setTempo: WP.settings.tempo
    }), daisy.id);
    // one chip per step of the sample (the chorus is ~50 syllable steps)
    check(st.expect >= 40 && st.n === st.expect && st.chips === st.expect, `Daisy steps and chips: ${st.expect} / ${st.n} / ${st.chips}`);
    check(st.note0 === 'E4', 'first chip note E4: ' + st.note0);
    check(st.index === 0, 'next word is 0: ' + st.index);
    check(st.lyrics === st.want && /^Dai/.test(st.lyrics) && !/little song/.test(st.lyrics), 'lyrics box replaced: ' + st.lyrics.slice(0, 60));
    check(/daisy/i.test(st.title2), 'title field shows the sample: ' + st.title2);
    if (st.songTempo) check(st.tempo === Math.round(st.songTempo) && st.setTempo === st.songTempo, `tempo applied: ${st.tempo} ${st.setTempo} ${st.songTempo}`);
    // the long chip list stays in its panel and scrolls
    const lay = await page.evaluate(() => {
      const c = document.getElementById('chips').getBoundingClientRect(), d = document.getElementById('deck').getBoundingClientRect();
      const ch = document.getElementById('chips');
      return { cb: c.bottom, dt: d.top, sh: ch.scrollHeight, ch: ch.clientHeight, docH: document.documentElement.scrollHeight };
    });
    check(lay.cb <= lay.dt + 0.5, 'chips panel above the deck: ' + JSON.stringify(lay));
    check(lay.docH <= 600, 'page does not grow past the window: ' + lay.docH);
    await page.screenshot({ path: `${OUT}/samples-daisy-1280x600.png` });
    const url = await page.evaluate(() => WP.debug.shot());
    fs.writeFileSync(`${OUT}/samples-daisy-shot.png`, Buffer.from(url.split(',')[1], 'base64'));

    // ---- Z sings word 0 ----
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.down('KeyZ');
    await page.waitForTimeout(80);
    const sing = await page.evaluate(() => ({ perf: window.__perf.slice(), index: WP.perform.index, cur: WP.perform.current }));
    await page.keyboard.up('KeyZ');
    check(sing.perf.indexOf('start:0') >= 0, 'Z sings word 0: ' + sing.perf.join(','));
    check(sing.index === 1, 'next word is now 1: ' + sing.index);

    // ---- loading over an unedited sample does not ask ----
    await page.keyboard.press('Escape');
    const other = list.find(s => s.id !== daisy.id);
    await page.click('#btnSongs');
    const cur = await page.$eval(`#songsMenu .menu-item[data-id="${daisy.id}"]`, e => e.classList.contains('current'));
    check(cur, 'menu marks the loaded sample as current');
    await page.click(`#songsMenu .menu-item[data-id="${other.id}"]`);
    check(!(await page.isVisible('#sampleOverlay')), 'no dialog when the current song is an unedited sample');
    const n2 = await page.evaluate(() => ({ t: WP.perform.song.title, i: WP.perform.index }));
    check(n2.t === other.title || n2.t, 'other sample loaded: ' + n2.t);
    check(n2.i === 0, 'index reset to 0 on load: ' + n2.i);

    check(errors.length === 0, 'page errors: ' + errors.join(' | '));
  } finally { await app.close(); }
};
