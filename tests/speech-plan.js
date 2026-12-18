// Speech: word plans (onset / nucleus / coda, stress choice, diphthongs, affricates, vowel-less words,
// coarticulation) for the starter song and edge cases. Runs in Node (pure functions).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.resolve(__dirname, '..');

function loadSpeech() {
  const sb = { console, Map, Set };
  sb.window = sb; sb.globalThis = sb;
  vm.createContext(sb);
  for (const f of ['js/gen/dict.js', 'js/speech/text.js', 'js/speech/phonemes.js', 'js/speech/plan.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sb, { filename: f });
  }
  return sb.WP;
}
function ok(c, msg) { if (!c) throw new Error(msg); }

module.exports = async function () {
  const WP = loadSpeech();
  const S = WP.speech;
  const KEYS = Object.keys(S.NEUTRAL);
  const phs = segs => segs.map(s => s.ph).join(' ');

  // Expected [onset phonemes, nucleus, coda phonemes] for every word of the starter song.
  const song = 'oh my voice is made of air / every word I hold is here / press the key and sing along / ' +
    "that's the way I sing this song";
  const expect = {
    oh: ['', 'OW', ''], my: ['M', 'AY', ''], voice: ['V', 'OY', 'S'], is: ['', 'IH', 'Z'], made: ['M', 'EY', 'D'],
    of: ['', 'AH', 'V'], air: ['', 'EH', 'R'], every: ['', 'EH', 'V ER IY'], word: ['W', 'ER', 'D'],
    i: ['', 'AY', ''], hold: ['HH', 'OW', 'L D'], here: ['HH', 'IY', 'R'], press: ['P R', 'EH', 'S'],
    the: ['DH', 'AH', ''], key: ['K K', 'IY', ''], and: ['', 'AH', 'N D'], sing: ['S', 'IH', 'NG'],
    along: ['AH L', 'AO', 'NG'], "that's": ['DH', 'AE', 'T S'], way: ['W', 'EY', ''], this: ['DH', 'IH', 'S'],
    song: ['S', 'AO', 'NG']
  };
  const words = S.lyrics(song);
  ok(words.length === 26, 'starter song has 26 words, got ' + words.length);
  ok(words[6].brk && words[12].brk && words[18].brk && !words[25].brk, 'phrase breaks');
  for (const w of words) {
    const p = S.plan(w.text);
    const e = expect[w.text];
    ok(e, 'no expectation for ' + w.text);
    const got = [phs(p.onset), p.nucleus.seg.ph, phs(p.coda)];
    ok(JSON.stringify(got) === JSON.stringify(e), w.text + ': ' + JSON.stringify(got) + ' expected ' + JSON.stringify(e));
    // Full ctrl frames everywhere.
    const all = p.onset.concat([p.nucleus.seg], p.nucleus.seg2 ? [p.nucleus.seg2] : [], p.coda);
    for (const s of all) {
      ok(typeof s.ph === 'string' && s.dur > 0 && typeof s.burst === 'boolean', w.text + ' seg shape');
      for (const k of KEYS) ok(typeof s.ctrl[k] === 'number' && s.ctrl[k] >= 0 && s.ctrl[k] <= 1, w.text + ' ' + s.ph + ' ctrl.' + k);
    }
    ok(p.text === w.text && typeof p.ph === 'string', 'plan text/ph');
  }

  // Stress choice: "every" holds EH (first syllable), "along" holds AO (second), earlier vowel short.
  const along = S.plan('along');
  ok(along.onset[0].ph === 'AH' && along.onset[0].dur >= 80 && along.onset[0].dur <= 125, 'along: quick first syllable');
  ok(S.plan('every').nucleus.seg.ph === 'EH', 'every: EH held');
  ok(S.plan('banana').nucleus.seg.ph === 'AE' && phs(S.plan('banana').onset) === 'B AH N', 'banana');
  ok(S.plan('tomorrow').nucleus.seg.ph === 'AA', 'tomorrow holds AA');

  // Diphthongs have a second target; monophthongs do not.
  ok(S.plan('my').nucleus.seg2 && S.plan('my').nucleus.seg2.ctrl.tongueX > S.plan('my').nucleus.seg.ctrl.tongueX, 'AY moves front');
  ok(S.plan('now').nucleus.seg2 && S.plan('now').nucleus.seg2.ctrl.lipRound > 0.6, 'AW rounds');
  ok(S.plan('see').nucleus.seg2 === null, 'IY monophthong');

  // Affricates become closure (burst) + fricative release.
  const ch = S.plan('church');
  ok(ch.onset.length === 2 && ch.onset[0].burst && ch.onset[1].ctrl.fric > 0.5, 'CH onset as two segs');
  ok(ch.coda.length === 2 && ch.coda[0].burst, 'CH coda');

  // Vowel-less words hold something sensible.
  ok(S.plan('hmm').nucleus.seg.ph === 'M', 'hmm holds M');
  ok(S.plan('shh').nucleus.seg.ph === 'SH', 'shh holds SH');
  ok(S.plan('psst').nucleus.seg.ph === 'S', 'psst holds S');
  ok(S.plan('').nucleus.seg.ph === 'AH', 'empty word gives a schwa');

  // Overrides.
  const ov = S.plan('tomato', 't ah m aa1 t ow0');
  ok(ov.ph === 'T AH0 M AA1 T OW0' && ov.nucleus.seg.ph === 'AA', 'override used, stress respected, undigited vowel unstressed: ' + ov.ph);
  // Overrides with no stress digits: copy the word's own stress pattern, else the first vowel is held.
  const ud = S.plan('tomato', 't ah m ey t ow');
  ok(ud.ph === 'T AH0 M EY1 T OW2' && ud.nucleus.seg.ph === 'EY', 'undigited override takes dictionary stress: ' + ud.ph);
  const ud2 = S.plan('zzq', 'b ey b iy');
  ok(ud2.ph === 'B EY1 B IY0' && ud2.nucleus.seg.ph === 'EY', 'undigited override holds the first vowel: ' + ud2.ph);
  ok(S.plan('x', 'B AA1 Q9 D').ph === 'B AA1 D', 'invalid override symbols dropped');

  // Aspiration after voiceless stops, not after s.
  ok(S.plan('pat').onset.length === 2 && S.plan('pat').onset[1].ctrl.asp > 0.3, 'pat aspirated');
  ok(S.plan('bat').onset.length === 1, 'bat unaspirated');
  ok(S.plan('spin').onset.length === 2, 'spin: s + unaspirated p');

  // Coarticulation: k before ee is fronted vs k before oo; s before oo is rounded.
  ok(S.plan('key').onset[0].ctrl.tongueX > S.plan('coo').onset[0].ctrl.tongueX + 0.4, 'k fronted before IY');
  // s/z keep their own spread, open lips (rounding from the vowel only leans in a little), so a rounded
  // neighbour cannot filter the hiss away; sh keeps its own rounding.
  for (const w of ['soon', 'sue', 'so', 'zoo']) {
    const c = S.plan(w).onset[0].ctrl;
    ok(c.lipOpen >= 0.8 && c.lipRound <= 0.3, w + ': s/z lips ' + c.lipOpen.toFixed(2) + '/' + c.lipRound.toFixed(2));
  }
  for (const w of ['bus', 'goes', 'was', 'because']) {
    const c = S.plan(w).coda.find(s => /^(S|Z)$/.test(s.ph)).ctrl;
    ok(c.lipOpen >= 0.8 && c.lipRound <= 0.3, w + ': coda s/z lips ' + c.lipOpen.toFixed(2) + '/' + c.lipRound.toFixed(2));
  }
  ok(S.plan('soon').onset[0].ctrl.lipRound > S.plan('see').onset[0].ctrl.lipRound, 'some anticipatory rounding on s');
  // sh keeps mild rounding of its own (.3: more pulled the hiss peak down to ~2 kHz), more than s in the same context.
  ok(S.plan('show').onset[0].ctrl.lipRound >= 0.3 && S.plan('show').onset[0].ctrl.lipRound > S.plan('so').onset[0].ctrl.lipRound, 'sh stays rounded');
  for (const p of ['S', 'Z', 'SH', 'ZH', 'F', 'V', 'TH', 'DH']) {
    const c = S.PHONEMES[p].ctrl;
    ok(c.lipOpen != null && c.lipRound != null, p + ' sets its own lips');
  }
  ok(S.plan('two').onset[0].ctrl.lipRound > 0.8 && S.plan('tea').onset[0].ctrl.lipRound < 0.2, 't rounds before UW');
  // h takes the vowel shape.
  ok(Math.abs(S.plan('he').onset[0].ctrl.tongueX - S.PHONEMES.IY.ctrl.tongueX) < 1e-9, 'h shaped like next vowel');
};
