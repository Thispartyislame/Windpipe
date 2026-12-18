#!/usr/bin/env node
// Intelligibility check: renders words through the real speech plan + voice DSP (offline, same code as the
// app), writes a WAV per word (plus one file with all of them in a row) and prints the measured vowel
// formants of each held nucleus next to textbook adult values.
//
//   node tools/check-words.js [--out DIR] [--note A3] [--hold 0.7] [--tract 1.0] [--json] [word ...]
//
// No words given: the hVd vowel set, diphthongs, minimal pairs and the starter song.
// Runs in Node: loads the app's classic scripts into a sandbox with a fake `window` (no browser needed),
// which works as long as js/voice/dsp.js, analyze.js and offline.js do not need the DOM at load time.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const flag = k => { const i = args.indexOf(k); if (i < 0) return false; args.splice(i, 1); return true; };
const OUT = opt('--out', path.join(os.tmpdir(), 'windpipe-wav', 'speech'));
const NOTE = opt('--note', 'A2');
const HOLD = +opt('--hold', 0.7);
const TRACT = +opt('--tract', 1.0);
const JSON_OUT = flag('--json');

// Textbook adult male F1/F2 (Peterson & Barney / Hillenbrand style averages).
const TARGET = { IY: [270, 2290], IH: [390, 1990], EH: [530, 1840], AE: [660, 1720], AA: [730, 1090],
  AO: [570, 840], UH: [440, 1020], UW: [300, 870], AH: [640, 1190], ER: [490, 1350],
  EY: [480, 1980], AY: [700, 1200], AW: [700, 1150], OW: [500, 900], OY: [550, 850] };
const DEFAULT_WORDS = ("heed hid head had hod hawed hood who'd hud heard bait bite bout boat boy " +
  'bat bet bit sip ship pat bat zip vat thin then chin gin measure mom nun sung yes wet ' +
  'oh my voice is made of air every word i hold is here press the key and sing along').split(' ');

// Load app scripts into one sandbox, the same order as index.html.
function loadApp() {
  const sandbox = { console, Math, Float32Array, Float64Array, Int16Array, Uint8Array, Int32Array, Uint32Array,
    ArrayBuffer, DataView, Map, Set, setTimeout, clearTimeout, Promise, performance: { now: () => Date.now() } };
  sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
  sandbox.location = { search: '?test=1', href: 'file:///index.html?test=1' };
  sandbox.document = undefined;
  vm.createContext(sandbox);
  const files = ['js/core.js', 'js/gen/dict.js', 'js/speech/text.js', 'js/speech/phonemes.js', 'js/speech/plan.js',
    'js/voice/dsp.js', 'js/voice/analyze.js', 'js/voice/offline.js'];
  for (const f of files) {
    const p = path.join(ROOT, f);
    if (!fs.existsSync(p)) { if (f.startsWith('js/voice/')) throw new Error('missing ' + f + ' (voice not built yet)'); continue; }
    try { vm.runInContext(fs.readFileSync(p, 'utf8'), sandbox, { filename: f }); }
    catch (e) { if (f === 'js/core.js') console.warn('core.js did not load in Node (' + e.message + '), continuing'); else throw e; }
  }
  return sandbox.WP;
}

function noteHz(n) {
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(n);
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  return 440 * Math.pow(2, ((+m[3] + 1) * 12 + base - 69) / 12);
}

// Voice events for one word: onset + nucleus while "held", then coda and a relax, like the performer does.
function wordEvents(WP, plan, t0, rate, hz, hold) {
  const ms = s => s.dur;
  const on = plan.onset.concat([plan.nucleus.seg], plan.nucleus.seg2 ? [plan.nucleus.seg2] : []);
  const onsetMs = plan.onset.reduce((a, s) => a + ms(s), 0);
  const tOff = t0 + Math.round((onsetMs / 1000 + hold) * rate);
  const codaMs = plan.coda.reduce((a, s) => a + ms(s), 0);
  const ev = [
    { t: t0, type: 'pitch', hz, glide: 0 },
    { t: t0, type: 'gain', value: 1, ms: 8 },
    { t: t0, type: 'seq', segs: on.map(s => ({ ctrl: s.ctrl, dur: s.dur })) },
    { t: tOff, type: 'seq', segs: plan.coda.map(s => ({ ctrl: s.ctrl, dur: s.dur })).concat([{ ctrl: WP.speech.REST || WP.speech.NEUTRAL, dur: 100 }]) },
    { t: tOff + Math.round((codaMs + 40) / 1000 * rate), type: 'gain', value: 0, ms: 60 }
  ];
  // Nucleus analysis window: middle of the hold (skip the transition in, stop before release).
  const nStart = t0 + Math.round((onsetMs / 1000 + Math.min(0.15, hold * 0.3)) * rate);
  const nEnd = tOff - Math.round(0.05 * rate);
  return { ev, end: tOff + Math.round((codaMs + 200) / 1000 * rate), nStart, nEnd };
}


// Render one word; returns {samples, rate, f1, f2, plan}.
function renderWord(WP, word, o = {}) {
  const rate = o.rate || 44100, hz = o.hz || noteHz(NOTE), hold = o.hold || HOLD;
  const plan = WP.speech.plan(word, o.ph);
  const t0 = Math.round(0.05 * rate);
  const w = wordEvents(WP, plan, t0, rate, hz, hold);
  const events = [{ t: 0, type: 'set', key: 'tractSize', value: o.tract || TRACT }].concat(w.ev);
  const r = WP.voice.renderOffline(events, w.end / rate + 0.1, { rate, seed: 1 });
  const A = WP.analyze, sec = x => x / rate;
  const all = A.formantsAt(r.samples, rate, sec(w.nStart), sec(w.nEnd)) || [];
  let start = all, end = all;
  if (plan.nucleus.seg2) {
    // Diphthong: first element right after the onset (during the first seg), second at the end of the hold.
    const onsetEnd = t0 + Math.round(plan.onset.reduce((a, s) => a + s.dur, 0) / 1000 * rate);
    start = A.formantsAt(r.samples, rate, sec(onsetEnd) + 0.04, sec(onsetEnd) + Math.max(0.06, plan.nucleus.seg.dur / 1000)) || [];
    end = A.formantsAt(r.samples, rate, sec(w.nEnd) - 0.15, sec(w.nEnd)) || [];
  }
  return { samples: r.samples, rate: r.rate, plan, f1: all[0], f2: all[1], start: [start[0], start[1]], end: [end[0], end[1]] };
}

function main() {
  const WP = loadApp();
  if (!WP.voice || !WP.voice.renderOffline || !WP.analyze) throw new Error('WP.voice.renderOffline / WP.analyze not available');
  fs.mkdirSync(OUT, { recursive: true });
  const words = args.length ? args : DEFAULT_WORDS;
  const rows = [], chain = [];
  for (const word of words) {
    const r = renderWord(WP, word);
    const nv = r.plan.nucleus.seg.ph, tgt = TARGET[nv];
    const fname = word.replace(/[^a-z0-9]+/gi, '_') + '.wav';
    fs.writeFileSync(path.join(OUT, fname), Buffer.from(WP.analyze.toWav(r.samples, r.rate)));
    chain.push(r.samples);
    let peak = 0, nan = false;
    for (const s of r.samples) { if (s !== s) nan = true; else if (Math.abs(s) > peak) peak = Math.abs(s); }
    const row = { word, ph: r.plan.ph, vowel: nv, f1: Math.round(r.f1), f2: Math.round(r.f2),
      start: r.start.map(Math.round), end: r.end.map(Math.round), target: tgt || null, peak: +peak.toFixed(3), nan };
    rows.push(row);
    if (!JSON_OUT) {
      const cmp = r.plan.nucleus.seg2 ? r.start : [r.f1, r.f2];
      const t = tgt ? `target ${tgt[0]}/${tgt[1]}  err ${Math.round(cmp[0] - tgt[0])}/${Math.round(cmp[1] - tgt[1])}` : '';
      const d = r.plan.nucleus.seg2 ? `  start ${row.start.join('/')} end ${row.end.join('/')}` : '';
      console.log(`${word.padEnd(9)} ${r.plan.ph.padEnd(18)} ${nv.padEnd(3)} F1/F2 ${String(row.f1).padStart(4)}/${String(row.f2).padEnd(5)} ${t}${d}${nan ? '  NaN!' : ''}`);
    }
  }
  // All words in a row, 0.15 s apart, for quick listening.
  const rate = 44100, gap = Math.round(0.15 * rate);
  const total = chain.reduce((a, s) => a + s.length + gap, 0);
  const all = new Float32Array(total);
  let o = 0; for (const s of chain) { all.set(s, o); o += s.length + gap; }
  fs.writeFileSync(path.join(OUT, '_all.wav'), Buffer.from(WP.analyze.toWav(all, rate)));
  if (JSON_OUT) console.log(JSON.stringify(rows));
  else console.log('WAVs in', OUT);
  return rows;
}

module.exports = { loadApp, renderWord, wordEvents, noteHz, TARGET };
if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}
