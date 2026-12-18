#!/usr/bin/env node
// Vowel tuner: searches tongueX / tongueY / lipOpen (lipRound fixed per vowel) so that the rendered vowel's
// measured F1/F2 (WP.analyze.formantsAt on WP.voice.renderOffline output, the same DSP as the app) come
// close to textbook adult values. Prints the best ctrl per vowel; copy the values into js/speech/phonemes.js.
//
//   node tools/tune-vowels.js [--write] [IY UW ...]   (default: all monophthongs and diphthong end points)
//   --write updates the TUNED block in js/speech/phonemes.js with the results (other entries kept).
//
// Error = squared log-ratio of F1 and F2 to the target, plus a penalty when the tract is nearly closed
// (quiet, buzzy vowels) or the analysis finds no formants. Coarse grid, then coordinate refinement.
'use strict';
const { loadApp } = require('./check-words.js');

const WP = loadApp();
const SETTINGS = { tenseness: 0.6, breath: 0.15, tractSize: 1.0, vibRate: 5.5, vibDepth: 35, glide: 60, volume: 0.8, room: 0 };
const RATE = 44100;

// name: [F1, F2, lipRound, phoneme key, which ctrl ('ctrl' or 'ctrl2')]
const TARGETS = {
  IY: [270, 2290, 0.0, 'IY', 'ctrl'], IH: [390, 1990, 0.05, 'IH', 'ctrl'], EH: [530, 1840, 0.05, 'EH', 'ctrl'],
  AE: [660, 1720, 0.0, 'AE', 'ctrl'], AA: [730, 1090, 0.1, 'AA', 'ctrl'], AO: [570, 840, 0.9, 'AO', 'ctrl'],
  UH: [440, 1020, 0.6, 'UH', 'ctrl'], UW: [300, 870, 1.0, 'UW', 'ctrl'], AH: [640, 1190, 0.15, 'AH', 'ctrl'],
  'EY.1': [480, 1960, 0.05, 'EY', 'ctrl'], 'EY.2': [330, 2200, 0.0, 'EY', 'ctrl2'],
  'AY.1': [710, 1250, 0.1, 'AY', 'ctrl'], 'AY.2': [400, 2000, 0.0, 'AY', 'ctrl2'],
  'AW.1': [710, 1250, 0.1, 'AW', 'ctrl'], 'AW.2': [450, 1000, 0.85, 'AW', 'ctrl2'],
  'OW.1': [500, 900, 0.7, 'OW', 'ctrl'], 'OW.2': [380, 800, 0.95, 'OW', 'ctrl2'],
  'OY.1': [560, 860, 0.9, 'OY', 'ctrl'], 'OY.2': [420, 1900, 0.0, 'OY', 'ctrl2']
};

// Articulatory boxes [xMin, xMax, yMin, yMax] so the head view shows a sensible tongue (front vowels
// front, high vowels high): the tube model has other shapes with the same formants that look wrong.
const FRONT = [0.6, 1], BACK = [0, 0.45], CENTRAL = [0.1, 0.65];
const HIGH = [0, 0.3], MIDHIGH = [0.1, 0.5], MID = [0.3, 0.7], LOW = [0.6, 1];
const BOX = { IY: FRONT.concat(HIGH), IH: FRONT.concat(MIDHIGH), EH: FRONT.concat(MID), AE: FRONT.concat(LOW),
  AA: BACK.concat(LOW), AO: BACK.concat(LOW), UH: BACK.concat(MIDHIGH), UW: BACK.concat(HIGH), AH: CENTRAL.concat(MID),
  'EY.1': FRONT.concat(MID), 'EY.2': FRONT.concat(HIGH), 'AY.1': CENTRAL.concat(LOW), 'AY.2': FRONT.concat(MIDHIGH),
  'AW.1': CENTRAL.concat(LOW), 'AW.2': BACK.concat(MIDHIGH), 'OW.1': BACK.concat(MID), 'OW.2': BACK.concat(HIGH),
  'OY.1': BACK.concat(LOW), 'OY.2': FRONT.concat(MIDHIGH) };

function measure(ctrl) {
  const c = WP.speech.frame(ctrl);
  const ev = [{ t: 0, type: 'pitch', hz: 110, glide: 0 }, { t: 0, type: 'gain', value: 1, ms: 5 },
    { t: 0, type: 'seq', segs: [{ ctrl: c, dur: 2000 }] }];
  const r = WP.voice.renderOffline(ev, 0.45, { rate: RATE, seed: 1, settings: SETTINGS, meters: false });
  const f = WP.analyze.formantsAt(r.samples, RATE, 0.25, 0.45) || [];
  const rms = Math.sqrt(r.samples.subarray(Math.round(0.25 * RATE)).reduce((a, x) => a + x * x, 0) / (0.2 * RATE));
  const d = WP.dsp.diameters(c);
  let dmin = 9; for (let i = 8; i < 44; i++) dmin = Math.min(dmin, d[i]);
  return { f1: f[0], f2: f[1], f3: f[2], rms, dmin };
}

function cost(m, t) {
  if (!(m.f1 > 0) || !(m.f2 > 0)) return 99;
  let e = Math.pow(Math.log(m.f1 / t[0]), 2) + Math.pow(Math.log(m.f2 / t[1]), 2);
  if (m.dmin < 0.3) e += (0.3 - m.dmin) * 2;      // keep a clear vowel channel (no fricative-like gaps)
  return e;
}

function tune(name) {
  const t = TARGETS[name];
  const base = { lipOpen: 0.7, tipClose: 0, backClose: 0, velum: 0, voice: 1, fric: 0, asp: 0 };
  const make = (x, y, lo) => Object.assign({}, base, { tongueX: x, tongueY: y, lipOpen: lo, lipRound: t[2] });
  const cache = new Map();
  const ev = p => {
    const k = p.map(v => v.toFixed(3)).join(',');
    if (!cache.has(k)) { const m = measure(make(p[0], p[1], p[2])); cache.set(k, { p, m, c: cost(m, t) }); }
    return cache.get(k);
  };
  const box = BOX[name] || [0, 1, 0, 1];
  const lim = [[box[0], box[1]], [box[2], box[3]], [0.15, 1]];
  const starts = [];
  for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
    starts.push(ev([box[0] + (box[1] - box[0]) * i / 6, box[2] + (box[3] - box[2]) * j / 6, base.lipOpen]));
  }
  starts.sort((a, b) => a.c - b.c);
  let best = null;
  for (const s of starts.slice(0, 3)) {
    let cur = s;
    for (const step of [0.08, 0.04, 0.02, 0.01]) {
      let improved = true;
      while (improved) {
        improved = false;
        for (let dim = 0; dim < 3; dim++) for (const sg of [-1, 1]) {
          const p = cur.p.slice(); p[dim] = Math.min(lim[dim][1], Math.max(lim[dim][0], p[dim] + sg * step));
          const r = ev(p);
          if (r.c < cur.c - 1e-6) { cur = r; improved = true; }
        }
      }
    }
    if (!best || cur.c < best.c) best = cur;
  }
  return best;
}

const argv = process.argv.slice(2);
const WRITE = argv.includes('--write');
const pick = argv.filter(a => a !== '--write');
const names = pick.length ? pick : Object.keys(TARGETS);
const results = {};
for (const n of names) {
  const b = tune(n), t = TARGETS[n], m = b.m;
  results[n] = { v: [b.p[0], b.p[1], b.p[2], t[2]], note: `${t[0]}/${t[1]} -> ${Math.round(m.f1)}/${Math.round(m.f2)}` };
  console.log(`${n.padEnd(5)} tongueX ${b.p[0].toFixed(2)} tongueY ${b.p[1].toFixed(2)} lipOpen ${b.p[2].toFixed(2)} lipRound ${t[2].toFixed(2)}` +
    `  F1/F2/F3 ${Math.round(m.f1)}/${Math.round(m.f2)}/${Math.round(m.f3)}  target ${t[0]}/${t[1]}  rms ${m.rms.toFixed(3)} dmin ${m.dmin.toFixed(2)} cost ${b.c.toFixed(3)}`);
}

if (WRITE) {
  const fs = require('fs'), path = require('path');
  const file = path.join(__dirname, '..', 'js', 'speech', 'phonemes.js');
  const src = fs.readFileSync(file, 'utf8');
  const a = src.indexOf('  var TUNED = {'), b = src.indexOf('  };', a);
  if (a < 0 || b < 0) throw new Error('TUNED block not found in phonemes.js');
  const old = {};
  for (const line of src.slice(a, b).split('\n')) {
    const m = /^\s+'?([A-Z.12]+)'?: \[([^\]]+)\],?\s*(?:\/\/ (.*))?$/.exec(line);
    if (m) old[m[1]] = { v: m[2].split(',').map(Number), note: m[3] || '' };
  }
  const all = Object.assign(old, results);
  const order = Object.keys(TARGETS).filter(k => all[k]);
  const body = order.map(k => `    ${/\./.test(k) ? "'" + k + "'" : k}: [${all[k].v.map(x => x.toFixed(2)).join(', ')}],`.padEnd(42) + `// ${all[k].note}`).join('\n');
  fs.writeFileSync(file, src.slice(0, a) + '  var TUNED = {\n' + body.replace(/,(\s*\/\/[^\n]*)$/, '$1') + '\n' + src.slice(b));
  console.log('updated', path.relative(process.cwd(), file));
}
