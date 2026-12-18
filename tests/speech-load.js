// Speech: the dictionary and speech scripts load as plain <script> tags from file:// in Chromium, fast,
// with no page errors, and give the same answers as in Node. Uses a temporary page outside the repo so it
// does not depend on index.html.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');

module.exports = async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-speech-'));
  const src = f => 'file://' + path.join(ROOT, f);
  const html = `<!doctype html><meta charset="utf-8"><script>window.__t0 = performance.now();</script>
<script src="${src('js/gen/dict.js')}"></script><script>window.__t1 = performance.now();</script>
<script src="${src('js/speech/text.js')}"></script><script src="${src('js/speech/phonemes.js')}"></script>
<script src="${src('js/speech/plan.js')}"></script><script>window.__t2 = performance.now();</script>`;
  const file = path.join(dir, 'speech.html');
  fs.writeFileSync(file, html);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto('file://' + file);
    const r = await page.evaluate(() => {
      const a = performance.now();
      const first = WP.speech.phonemes('hello');
      const b = performance.now();
      const plan = WP.speech.plan('along');
      return { load: window.__t1 - window.__t0, all: window.__t2 - window.__t0, firstLookup: b - a, first,
        count: WP.dict.count, nucleus: plan.nucleus.seg.ph, words: WP.speech.lyrics("Don't 2 / go").map(w => w.text) };
    });
    if (errors.length) throw new Error('page errors: ' + errors.join('; '));
    if (r.first !== 'HH AH0 L OW1' || r.nucleus !== 'AO') throw new Error('wrong results in browser ' + JSON.stringify(r));
    if (r.words.join(' ') !== "don't two go") throw new Error('lyrics in browser ' + r.words);
    // Generous limits (CI machines vary): parse+eval of the dict script and the first lookup (builds the map).
    if (r.load > 300) throw new Error('dict.js load too slow: ' + r.load.toFixed(0) + ' ms');
    if (r.firstLookup > 300) throw new Error('first lookup too slow: ' + r.firstLookup.toFixed(0) + ' ms');
    if (process.env.WP_VERBOSE) console.log('  dict load', r.load.toFixed(1), 'ms, first lookup', r.firstLookup.toFixed(1), 'ms,', r.count, 'entries');
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
