// Knobs change WP.settings: drag up/down (Shift = finer), wheel, double-click reset, keyboard arrows,
// and follow settings changed elsewhere.
const { open, check } = require('./lib');

module.exports = async function () {
  const app = await open({ viewport: { width: 1280, height: 720 } });
  const { page, errors } = app;
  const stacks = [];
  page.on('pageerror', e => stacks.push(e.stack));
  try {
    await page.waitForFunction(() => WP.ui && WP.ui.ready);
    const get = k => page.evaluate(k => WP.settings[k], k);
    const box = async key => (await page.locator(`.knob[data-key="${key}"] canvas`).boundingBox());

    // drag up raises, drag down lowers
    let b = await box('tenseness');
    const v0 = await get('tenseness');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 40, { steps: 5 });
    const tip = await page.evaluate(() => { const t = document.getElementById('knobTip'); return t.hidden ? '' : t.textContent; });
    await page.mouse.up();
    const v1 = await get('tenseness');
    check(v1 > v0 + 0.15, `drag up raises tenseness: ${v0} -> ${v1}`);
    check(/Tenseness: \d+%/.test(tip), 'value tooltip while dragging: ' + tip);

    // shift-drag is finer (same distance, smaller change)
    b = await box('breath');
    const bv0 = await get('breath');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 1, { steps: 1 });
    await page.keyboard.down('Shift');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 41, { steps: 5 });
    await page.keyboard.up('Shift');
    await page.mouse.up();
    const bv1 = await get('breath');
    check(bv1 > bv0 && bv1 - bv0 < 0.08, `shift-drag is fine: ${bv0} -> ${bv1}`);

    // double-click resets to the default
    b = await box('tenseness');
    await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
    check(Math.abs((await get('tenseness')) - 0.6) < 1e-6, 'double-click resets tenseness to 0.6');

    // wheel
    b = await box('vibDepth');
    const d0 = await get('vibDepth');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(50);
    const d1 = await get('vibDepth');
    check(d1 > d0, `wheel up raises vibrato depth: ${d0} -> ${d1}`);

    // keyboard: focus + arrows; Home on a knob goes to the minimum and does not reach the performer
    await page.locator('.knob[data-key="glide"]').focus();
    const g0 = await get('glide');
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
    const g1 = await get('glide');
    check(g1 > g0, `arrow up raises glide: ${g0} -> ${g1}`);
    await page.keyboard.press('ArrowDown');
    check((await get('glide')) < g1, 'arrow down lowers glide');
    await page.keyboard.press('End');
    check((await get('glide')) === 300, 'End = max');
    const aria = await page.locator('.knob[data-key="glide"]').getAttribute('aria-valuenow');
    check(+aria === 300, 'aria-valuenow follows: ' + aria);

    // ranges are clamped
    for (let i = 0; i < 5; i++) await page.keyboard.press('PageUp');
    check((await get('glide')) === 300, 'clamped at max');

    // settings changed elsewhere move the knob
    await page.evaluate(() => WP.setSetting('room', 0.9));
    await page.waitForTimeout(50);
    const txt = await page.locator('.knob[data-key="room"] .k-val').textContent();
    check(txt === '90%', 'knob follows settings: ' + txt);

    // the glowing value arc stays inside the canvas: at full value no lit pixels touch the canvas edge
    const edge = await page.evaluate(async () => {
      const k = WP.ui.knobs.list.find(x => x.def.key === 'volume');
      const old = WP.settings.volume;
      WP.setSetting('volume', 1); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const c = k.cv, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
      let lit = 0;
      for (let x = 0; x < W; x++) for (const y of [0, H - 1]) if (d[(y * W + x) * 4 + 3] > 8) lit++;
      for (let y = 0; y < H; y++) for (const x of [0, W - 1]) if (d[(y * W + x) * 4 + 3] > 8) lit++;
      WP.setSetting('volume', old);
      return lit;
    });
    check(edge === 0, 'knob glow clipped at the canvas edge: ' + edge + ' edge pixels lit');

    check(errors.length === 0, 'page errors: ' + errors.join(' | ') + ' ' + stacks.join(' | '));
  } finally { await app.close(); }
};
