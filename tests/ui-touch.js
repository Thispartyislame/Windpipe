// Touch / phone: at an iPhone-sized viewport (390x844, touch, mobile) the page fits without sideways scroll,
// SING/VIB/Back/Home sit inside the viewport at the bottom, holding SING starts a word and releasing ends it,
// SING+VIB held together turns vibrato on, Back/Home move the next word, a finger drag on the piano does not
// retune the selected word but a tap does. ?touch=1 shows the bar on desktop; plain desktop 1280x720 has none.
// Screenshots: /tmp/windpipe-shots/phone-*.png, touch-desktop-1280x720.png
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { open, check, ROOT } = require('./lib');
const OUT = '/tmp/windpipe-shots';

async function phone(query) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required']
  });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, deviceScaleFactor: 3,
    isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('file://' + path.join(ROOT, 'index.html') + '?' + (query || 'test=1'));
  await page.waitForFunction(() => window.WP && WP.ui && WP.ui.ready);
  return { browser, page, errors };
}

// Dispatch pointer events like a finger (Playwright's touchscreen.tap has no hold).
async function finger(page, sel, type, id, dx, dy) {
  await page.evaluate(([sel, type, id, dx, dy]) => {
    const el = document.querySelector(sel), r = el.getBoundingClientRect();
    const x = r.left + r.width / 2 + (dx || 0), y = r.top + r.height / 2 + (dy || 0);
    el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 1, bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
  }, [sel, type, id, dx, dy]);
}

module.exports = async function () {
  fs.mkdirSync(OUT, { recursive: true });
  let { browser, page, errors } = await phone();
  try {
    check(await page.evaluate(() => WP.ui.touch.enabled && document.body.classList.contains('touch')), 'touch mode on a coarse-pointer phone');
    await page.evaluate(() => { WP.ui.loadSample('daisy-bell'); });
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${OUT}/phone-390x844.png` });
    await page.screenshot({ path: `${OUT}/phone-390x844-full.png`, fullPage: true });

    const lay = await page.evaluate(() => {
      const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return { id, l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
      // every element inside the viewport width (ignoring the content of sideways scrollers)
      const wide = [];
      document.querySelectorAll('#app *').forEach(el => {
        if (el.closest('#knobs, #pianoWrap, #chips, .overlay, .popover, .menu') && !['knobs', 'pianoWrap', 'chips'].includes(el.id)) return;
        const b = el.getBoundingClientRect();
        if (b.width && (b.right > innerWidth + 0.5 || b.left < -0.5)) wide.push(el.id || el.className);
      });
      return {
        vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth, wide,
        bar: r('touchBar'), sing: r('tbSing'), vib: r('tbVib'), back: r('tbBack'), home: r('tbHome'), head: r('headPanel'), next: r('hudNext'),
        barFixed: getComputedStyle(document.getElementById('touchBar')).position, pianoScroll: document.getElementById('pianoWrap').scrollWidth > document.getElementById('pianoWrap').clientWidth
      };
    });
    check(lay.scrollW <= lay.vw, `no horizontal overflow at 390: scrollWidth ${lay.scrollW}`);
    check(lay.wide.length === 0, 'elements wider than the phone: ' + lay.wide.slice(0, 8).join(', '));
    for (const k of ['sing', 'vib', 'back', 'home']) {
      const b = lay[k];
      check(b.w > 30 && b.l >= 0 && b.r <= lay.vw && b.t >= 0 && b.b <= lay.vh, `${k} inside the viewport: ${JSON.stringify(b)}`);
    }
    check(lay.sing.w >= 140 && lay.sing.h >= 60, 'SING is big: ' + lay.sing.w + 'x' + lay.sing.h);
    check(lay.barFixed === 'fixed' && lay.bar.b >= lay.vh - 1 && lay.bar.t > lay.vh * 0.8, 'bar fixed at the bottom: ' + JSON.stringify(lay.bar));
    check(lay.head.t < lay.vh / 2 && lay.head.h >= 200, 'head view on top: ' + JSON.stringify(lay.head));
    check(lay.next.b <= lay.head.b && lay.next.r <= lay.vw, 'NEXT word in the head view');
    check(lay.pianoScroll, 'piano strip scrolls sideways on the phone');
    // the audio card is a tap card on touch
    check(/tap/i.test(await page.textContent('#startAudio .sa-text')), 'start card says Tap: ' + await page.textContent('#startAudio .sa-text'));

    // ---- SING hold / release ----
    await page.evaluate(() => { window.__perf = []; WP.on('perform', e => window.__perf.push(e.type + ':' + e.index + (e.type === 'vib' ? ':' + e.on : ''))); WP.perform.setIndex(0); });
    await finger(page, '#tbSing', 'pointerdown', 1);
    await page.waitForTimeout(60);
    let st = await page.evaluate(() => ({ s: WP.perform.state(), idx: WP.perform.index, cur: WP.perform.current, perf: window.__perf.slice(), cls: document.getElementById('tbSing').className }));
    check(st.perf.indexOf('start:0') >= 0, 'SING down starts word 0: ' + st.perf.join(','));
    check(st.s.phase === 'hold' && st.idx === 1 && st.cur === 0, 'holding: ' + JSON.stringify({ phase: st.s.phase, idx: st.idx, cur: st.cur }));
    check(/down/.test(st.cls), 'SING lit while held');
    await page.screenshot({ path: `${OUT}/phone-singing.png` });
    // VIB with a second finger while SING is held
    await finger(page, '#tbVib', 'pointerdown', 2);
    await page.waitForTimeout(30);
    st = await page.evaluate(() => ({ perf: window.__perf.slice(), s: WP.perform.state() }));
    check(st.perf.indexOf('vib:0:true') >= 0, 'SING+VIB: vibrato on: ' + st.perf.join(','));
    check(st.s.phase === 'hold', 'SING still held while VIB pressed');
    await page.screenshot({ path: `${OUT}/phone-sing-vib.png` });
    await finger(page, '#tbVib', 'pointerup', 2);
    await finger(page, '#tbSing', 'pointerup', 1);
    await page.waitForTimeout(30);
    st = await page.evaluate(() => ({ perf: window.__perf.slice(), s: WP.perform.state() }));
    check(st.perf.indexOf('vib:0:false') >= 0, 'VIB release: vibrato off: ' + st.perf.join(','));
    check(st.perf.some(p => /^end:0/.test(p)) || st.s.phase !== 'hold', 'SING release ends the word: ' + st.perf.join(',') + ' ' + st.s.phase);
    // pointercancel counts as a release (no stuck note)
    await finger(page, '#tbSing', 'pointerdown', 3);
    await page.waitForTimeout(30);
    check((await page.evaluate(() => WP.perform.state().phase)) === 'hold', 'second word holds');
    await finger(page, '#tbSing', 'pointercancel', 3);
    await page.waitForTimeout(30);
    check((await page.evaluate(() => WP.perform.state().phase)) !== 'hold', 'pointercancel releases SING');

    // ---- Back / Home ----
    let idx = await page.evaluate(() => WP.perform.index);
    check(idx === 2, 'two words sung: next = 2, got ' + idx);
    await finger(page, '#tbBack', 'pointerdown', 4); await finger(page, '#tbBack', 'pointerup', 4);
    check((await page.evaluate(() => WP.perform.index)) === 1, 'Back: next word 1');
    await finger(page, '#tbSing', 'pointerdown', 5); await finger(page, '#tbSing', 'pointerup', 5);
    await finger(page, '#tbSing', 'pointerdown', 6); await finger(page, '#tbSing', 'pointerup', 6);
    check((await page.evaluate(() => WP.perform.index)) === 3, 'after two taps next = 3');
    await finger(page, '#tbHome', 'pointerdown', 7); await finger(page, '#tbHome', 'pointerup', 7);
    check((await page.evaluate(() => WP.perform.index)) === 0, 'Home: next word 0');

    // ---- piano: drag does not retune, tap does ----
    await page.evaluate(() => { WP.ui.editor.select(0, false); });
    const note0 = await page.evaluate(() => WP.perform.song.words[0].note);
    await page.locator('#pianoWrap').scrollIntoViewIfNeeded();
    await finger(page, '#pianoCanvas', 'pointerdown', 8, -100, 10);
    await finger(page, '#pianoCanvas', 'pointermove', 8, -60, 10);
    await finger(page, '#pianoCanvas', 'pointerup', 8, -60, 10);
    check((await page.evaluate(() => WP.perform.song.words[0].note)) === note0, 'a finger drag on the piano does not change the note');
    await finger(page, '#pianoCanvas', 'pointerdown', 9, -100, 10);
    await finger(page, '#pianoCanvas', 'pointercancel', 9, -100, 10);
    check((await page.evaluate(() => WP.perform.song.words[0].note)) === note0, 'a cancelled touch (scroll) does not change the note');
    const tapped = await page.evaluate(() => {
      const cv = document.getElementById('pianoCanvas'), r = cv.getBoundingClientRect();
      return WP.ui.midiToNote(WP.ui.piano.hit(r.width / 2 - 100, r.height / 2 + 10, r.width, r.height));
    });
    await finger(page, '#pianoCanvas', 'pointerdown', 10, -100, 10);
    await finger(page, '#pianoCanvas', 'pointerup', 10, -100, 10);
    const note1 = await page.evaluate(() => WP.perform.song.words[0].note);
    check(note1 === tapped && note1 !== note0 || tapped === note0, `a tap sets the note: ${note0} -> ${note1} (key ${tapped})`);
    await page.screenshot({ path: `${OUT}/phone-390x844-bottom.png` });
    check(errors.length === 0, 'page errors: ' + errors.join(' | '));
  } finally { await browser.close(); }

  // ---- real tap through Playwright's touchscreen (hasTouch) on SING: a quick word ----
  ({ browser, page, errors } = await phone());
  try {
    await page.evaluate(() => { window.__perf = []; WP.on('perform', e => window.__perf.push(e.type)); });
    await page.tap('#tbSing');
    await page.waitForTimeout(50);
    const p = await page.evaluate(() => ({ perf: window.__perf, idx: WP.perform.index, held: Object.keys(WP.ui.touch.held) }));
    check(p.perf[0] === 'start' && p.idx === 1 && p.held.length === 0, 'a real tap on SING sings one word and lets go: ' + JSON.stringify(p));
    check(errors.length === 0, 'page errors: ' + errors.join(' | '));
  } finally { await browser.close(); }

  // ---- audio start failure shows the error on the card (no test=1, voice start stubbed to fail) ----
  ({ browser, page, errors } = await phone('touch=1'));
  try {
    const r = await page.evaluate(async () => {
      let calls = 0, sync = false, inHandler = false;
      WP.voice.start = function () { calls++; sync = inHandler; return Promise.reject(new Error('Test: no audio device')); };
      const b = document.getElementById('startAudio');
      b.addEventListener('click', () => { inHandler = true; setTimeout(() => { inHandler = false; }); }, true);
      b.click();
      await new Promise(r => setTimeout(r, 50));
      const sub1 = b.querySelector('.sa-sub').textContent, txt = b.querySelector('.sa-text').textContent;
      inHandler = true; b.click(); inHandler = false;
      await new Promise(r => setTimeout(r, 50));
      return { calls, sync, sub1, txt, state: WP.ui.audioState() };
    });
    check(r.state === 'failed' && /no audio device/.test(r.sub1) && /retry/i.test(r.sub1), 'failed start shows the error: ' + JSON.stringify(r));
    check(r.calls === 2 && r.sync, 'retry calls start() again, synchronously inside the click: ' + JSON.stringify(r));
    await page.screenshot({ path: `${OUT}/phone-audio-failed.png` });
    errors = errors.filter(e => !/no audio device|audio start failed/.test(e));
    check(errors.length === 0, 'page errors: ' + errors.join(' | '));
  } finally { await browser.close(); }

  // ---- desktop: ?touch=1 shows the bar, plain desktop does not ----
  let app = await open({ viewport: { width: 1280, height: 720 }, query: 'test=1&touch=1' });
  try {
    await app.page.waitForFunction(() => WP.ui && WP.ui.ready);
    const d = await app.page.evaluate(() => {
      const b = id => document.getElementById(id).getBoundingClientRect();
      return { vis: !document.getElementById('touchBar').hidden, bar: b('touchBar'), deck: b('deck'), sing: b('tbSing'), scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight };
    });
    check(d.vis && d.sing.width > 100, '?touch=1 shows SING on desktop');
    check(d.bar.top >= d.deck.bottom && d.bar.bottom <= 720 && d.scrollH <= 720 && d.scrollW <= 1280, 'bar below the deck, no overlap/overflow: ' + JSON.stringify(d));
    await app.page.evaluate(() => { window.__perf = []; WP.on('perform', e => window.__perf.push(e.type)); });
    await app.page.mouse.move(d.sing.left + 40, d.sing.top + 20);
    await app.page.mouse.down(); await app.page.waitForTimeout(40);
    check((await app.page.evaluate(() => WP.perform.state().phase)) === 'hold', 'mouse hold on SING holds');
    await app.page.mouse.up(); await app.page.waitForTimeout(30);
    check((await app.page.evaluate(() => WP.perform.state().phase)) !== 'hold', 'mouse release ends');
    await app.page.screenshot({ path: `${OUT}/touch-desktop-1280x720.png` });
    check(app.errors.length === 0, 'page errors: ' + app.errors.join(' | '));
  } finally { await app.close(); }

  app = await open({ viewport: { width: 1280, height: 720 } });
  try {
    await app.page.waitForFunction(() => WP.ui && WP.ui.ready);
    const d = await app.page.evaluate(() => ({ hidden: document.getElementById('touchBar').hidden, vis: document.getElementById('touchBar').getBoundingClientRect().height, touch: document.body.classList.contains('touch') }));
    check(d.hidden && d.vis === 0 && !d.touch, 'plain desktop: no touch bar ' + JSON.stringify(d));
  } finally { await app.close(); }
};
