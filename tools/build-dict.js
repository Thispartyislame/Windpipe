#!/usr/bin/env node
// Packs the CMU Pronouncing Dictionary into js/gen/dict.js (a plain classic script, no fetch at runtime).
//
//   node tools/build-dict.js [--words 40000] [--src DIR]
//
// Sources (downloaded once at build time into a temp cache, never by the app):
//   - cmudict.dict + LICENSE from github.com/cmusphinx/cmudict (BSD-style licence, kept in the output)
//   - word frequencies from the npm package subtlex-word-frequencies (SUBTLEXus counts), used only to
//     choose which entries to keep; none of its data is written to the output.
// Kept: the N most frequent words that are in cmudict (plain letters/apostrophes), common contractions of
// kept words, and every word listed in EXTRA below (tests and the starter song). First pronunciation only.
//
// Output format: WP.dict = {alpha, data, lookup(word)}. `alpha` lists the phoneme symbols; each phoneme
// (with its stress digit) is one character from CODES. `data` is one string of "word=codes" entries
// separated by spaces, sorted by word. lookup() builds a Map on first use.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'js', 'gen', 'dict.js');
const CMU_URL = 'https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict';
const LIC_URL = 'https://raw.githubusercontent.com/cmusphinx/cmudict/master/LICENSE';
const FREQ_URL = 'https://registry.npmjs.org/subtlex-word-frequencies/-/subtlex-word-frequencies-2.0.0.tgz';

const args = process.argv.slice(2);
const argOf = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const N_WORDS = +argOf('--words', 40000);
const CACHE = argOf('--src', path.join(os.tmpdir(), 'windpipe-dict-src'));

// Words always kept (tests, starter song, common lyric words the frequency list may split oddly).
const EXTRA = ('oh my voice is made of air every word i hold is here press the key and sing along ' +
  "that's the way i sing this song don't i'm you're we're they're it's can't won't isn't aren't wasn't " +
  "weren't didn't doesn't couldn't wouldn't shouldn't i've you've we've they've i'll you'll we'll they'll " +
  "she'll he'll it'll i'd you'd we'd they'd she'd he'd she's he's what's where's who's there's here's " +
  "let's ain't o'er 'cause 'til hmm shh mm psst zero one two three four five six seven eight nine ten " +
  'eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty ' +
  'sixty seventy eighty ninety hundred thousand million billion point first second third fourth fifth ' +
  'sixth seventh eighth ninth tenth twelfth twentieth hundredth thousandth minus and ' +
  'bat bet bit but boot book bought bait bite bout boat boy beat sip ship pat sat zip vat thin then ' +
  'measure chin gin yes wet hot heat hat hut hoot hood hid head had hawed who\'d hoed hide hay ' +
  'love heart baby night light fire rain dream sky blue moon sun star stars tears fly free soul').split(/\s+/);

const PH_CONS = 'B CH D DH F G HH JH K L M N NG P R S SH T TH V W Y Z ZH'.split(' ');
const PH_VOW = 'AA AE AH AO AW AY EH ER EY IH IY OW OY UH UW'.split(' ');
// One character per symbol: consonants, then each vowel with stress 0, 1, 2.
const ALPHA = PH_CONS.concat(...PH_VOW.map(v => [v + '0', v + '1', v + '2']));
// Printable ASCII minus space, quote, backslash, '=' (field separator) and '`' : plenty for 69 symbols.
const CODES = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i))
  .filter(c => !'"\\=`\''.includes(c)).slice(0, ALPHA.length).join('');

async function download(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return fs.readFileSync(file);
  console.log('downloading', url);
  const res = await fetch(url);
  if (!res.ok) throw new Error('download failed ' + res.status + ' ' + url);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(file, buf);
  return buf;
}

// Minimal tar reader: returns the contents of the named file inside a .tgz buffer.
function tgzFile(buf, name) {
  const tar = zlib.gunzipSync(buf);
  for (let o = 0; o + 512 <= tar.length;) {
    const n = tar.toString('utf8', o, o + 100).replace(/\0.*$/s, '');
    if (!n) break;
    const size = parseInt(tar.toString('utf8', o + 124, o + 136).replace(/\0.*$/s, '').trim() || '0', 8);
    if (n === name) return tar.subarray(o + 512, o + 512 + size);
    o += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(name + ' not found in tarball');
}

(async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  const cmuText = (await download(CMU_URL, path.join(CACHE, 'cmudict.dict'))).toString('utf8');
  const licence = (await download(LIC_URL, path.join(CACHE, 'LICENSE'))).toString('utf8').trim();
  const freqTgz = await download(FREQ_URL, path.join(CACHE, 'subtlex-word-frequencies-2.0.0.tgz'));
  const freq = JSON.parse(tgzFile(freqTgz, 'package/index.json').toString('utf8'));

  // Parse cmudict: "word pron # comment"; variants "word(2)" are skipped (first pronunciation wins).
  const cmu = new Map();
  for (const line of cmuText.split('\n')) {
    const m = /^(\S+)\s+([^#]+)/.exec(line);
    if (!m || /\(\d+\)$/.test(m[1])) continue;
    const w = m[1].toLowerCase();
    if (!/^[a-z']+$/.test(w) || cmu.has(w)) continue;
    cmu.set(w, m[2].trim());
  }

  // Frequency rank, case-folded.
  const counts = new Map();
  for (const e of freq) {
    const w = String(e.word).toLowerCase();
    counts.set(w, (counts.get(w) || 0) + e.count);
  }
  const ranked = [...counts.entries()].filter(([w]) => /^[a-z]+$/.test(w) && cmu.has(w))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(e => e[0]);
  const keep = new Set(ranked.slice(0, N_WORDS));
  // Single letters other than a / i are mostly fragments of contractions in the counts; keep all 26 so
  // spelled-out letters work.
  for (const c of 'abcdefghijklmnopqrstuvwxyz') if (cmu.has(c)) keep.add(c);
  // Contractions of common words (the frequency list splits them at the apostrophe).
  const top = new Set(ranked.slice(0, 3000));
  for (const w of cmu.keys()) {
    const m = /^([a-z]+)'(s|t|m|re|ve|ll|d)$/.exec(w);
    if (m && (m[2] !== 's' ? keep.has(m[1]) : top.has(m[1]))) keep.add(w);
    if (/^[a-z]+n't$/.test(w) && keep.has(w.replace(/n't$/, ''))) keep.add(w);
  }
  const missing = [];
  for (const w of EXTRA) { if (!w) continue; if (cmu.has(w)) keep.add(w); else missing.push(w); }
  if (missing.length) console.log('not in cmudict (fallback rules will handle):', missing.join(' '));

  const code = new Map(ALPHA.map((s, i) => [s, CODES[i]]));
  const words = [...keep].sort();
  const parts = [];
  for (const w of words) {
    const syms = cmu.get(w).split(/\s+/);
    if (syms.some(s => !code.has(s))) { console.log('skip (unknown symbol)', w, cmu.get(w)); continue; }
    parts.push(w + '=' + syms.map(s => code.get(s)).join(''));
  }
  const data = parts.join(' ');

  const out = [
    '// GENERATED by tools/build-dict.js - do not edit by hand. Run `node tools/build-dict.js` to rebuild.',
    '// ' + parts.length + ' entries from the CMU Pronouncing Dictionary (github.com/cmusphinx/cmudict), chosen',
    '// by SUBTLEXus word frequency. First pronunciation of each word only.',
    '//',
    '// CMU Pronouncing Dictionary licence:',
    ...licence.split('\n').map(l => ('// ' + l).trimEnd()),
    '(function () {',
    "  'use strict';",
    "  var WP = (typeof window !== 'undefined' ? window : globalThis).WP ||",
    "    ((typeof window !== 'undefined' ? window : globalThis).WP = {});",
    '  var alpha = ' + JSON.stringify(ALPHA.join(' ')) + '.split(" ");',
    '  var codes = ' + JSON.stringify(CODES) + ';',
    '  var data = ' + JSON.stringify(data) + ';',
    '  var map = null;',
    '  function build() {',
    '    var dec = {}, i;',
    '    for (i = 0; i < codes.length; i++) dec[codes[i]] = alpha[i];',
    '    map = new Map();',
    '    var items = data.split(" ");',
    '    for (i = 0; i < items.length; i++) {',
    '      var e = items[i], k = e.indexOf("="), c = e.slice(k + 1), ph = [];',
    '      for (var j = 0; j < c.length; j++) ph.push(dec[c[j]]);',
    '      map.set(e.slice(0, k), ph.join(" "));',
    '    }',
    '  }',
    '  WP.dict = {',
    '    count: ' + parts.length + ',',
    '    // ARPAbet with stress digits for a lowercase word, or null.',
    '    lookup: function (word) {',
    '      if (!map) build();',
    '      var r = map.get(String(word).toLowerCase());',
    '      return r === undefined ? null : r;',
    '    },',
    '    has: function (word) { if (!map) build(); return map.has(String(word).toLowerCase()); }',
    '  };',
    '})();',
    ''
  ].join('\n');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, out);
  console.log('wrote', path.relative(ROOT, OUT), parts.length, 'entries,', (out.length / 1024).toFixed(0), 'KB');
})().catch(e => { console.error(e); process.exit(1); });
