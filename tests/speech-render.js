// Speech through the real voice DSP (offline, in Node): tuned vowels land near textbook F1/F2, diphthongs
// move, minimal pairs come out measurably different, and nothing is NaN. Uses tools/check-words.js, which
// loads the same classic scripts as index.html into a sandbox.
const path = require('path');
const cw = require(path.resolve(__dirname, '..', 'tools', 'check-words.js'));

function ok(c, msg) { if (!c) throw new Error(msg); }

module.exports = async function () {
  const WP = cw.loadApp();
  const A = WP.analyze;
  // Monophthongs within 12% or 50 Hz (F1) / 12% (F2) of target (app settings incl. room, which lifts F1 a little).
  const words = { heed: 'IY', hid: 'IH', head: 'EH', had: 'AE', hod: 'AA', hood: 'UH', "who'd": 'UW', hud: 'AH', heard: 'ER' };
  const got = {};
  for (const w in words) {
    const r = cw.renderWord(WP, w, { hold: 0.5 });
    const t = cw.TARGET[words[w]];
    got[w] = [Math.round(r.f1), Math.round(r.f2)];
    ok(r.plan.nucleus.seg.ph === words[w], w + ' nucleus');
    ok((Math.abs(r.f1 / t[0] - 1) < 0.12 || Math.abs(r.f1 - t[0]) < 50) && Math.abs(r.f2 / t[1] - 1) < 0.12, w + ' F1/F2 ' + got[w] + ' target ' + t);
    for (const s of r.samples) if (s !== s) throw new Error(w + ' NaN');
  }
  // AO is the hardest for the tube model; allow more.
  const ao = cw.renderWord(WP, 'hawed', { hold: 0.5 });
  ok(ao.f1 > 480 && ao.f1 < 650 && ao.f2 > 750 && ao.f2 < 1050, 'AO ' + ao.f1 + '/' + ao.f2);

  // Diphthongs move from their first to their second element.
  const ay = cw.renderWord(WP, 'bite', { hold: 0.6 });
  ok(ay.start[0] > 600 && ay.end[0] < 480 && ay.end[1] - ay.start[1] > 500, 'AY moves ' + ay.start + ' -> ' + ay.end);
  const ow = cw.renderWord(WP, 'boat', { hold: 0.6 });
  ok(ow.start[0] - ow.end[0] > 70, 'OW closes ' + ow.start + ' -> ' + ow.end);

  // Minimal pairs: s vs sh (s has more energy above 4 kHz), p vs b (voicing starts later after p).
  const onsetEnd = r => 0.05 + r.plan.onset.reduce((a, s) => a + s.dur, 0) / 1000;
  const sip = cw.renderWord(WP, 'sip', { hold: 0.3 }), ship = cw.renderWord(WP, 'ship', { hold: 0.3 });
  const hiS = A.bandEnergy(sip.samples, sip.rate, 4000, 11000, 0.07, onsetEnd(sip) - 0.01);
  const hiSh = A.bandEnergy(ship.samples, ship.rate, 4000, 11000, 0.07, onsetEnd(ship) - 0.01);
  ok(hiS > 0.25 && hiS > hiSh * 2, 's vs sh high-band energy ' + hiS.toFixed(2) + ' vs ' + hiSh.toFixed(2));
  // Sibilant hiss survives rounded/back neighbours (review 1: "sue" .03, "goes" coda .00 before the fix).
  const fricHi = (w, lo, hi) => {
    const r = cw.renderWord(WP, w, { hold: 0.3 }), p = r.plan, re = /^(S|Z|SH|ZH)$/;
    let t = 0.05, s;
    if (p.onset.length && re.test(p.onset[0].ph)) s = p.onset[0];
    else {
      t += p.onset.reduce((a, x) => a + x.dur, 0) / 1000 + 0.3;
      s = p.coda.find(x => re.test(x.ph));
      t += p.coda.slice(0, p.coda.indexOf(s)).reduce((a, x) => a + x.dur, 0) / 1000;
    }
    return A.bandEnergy(r.samples, r.rate, lo, hi, t, t + s.dur / 1000);
  };
  const hiss = {};
  for (const w of ['sue', 'sun', 'so', 'bus', 'us']) { hiss[w] = fricHi(w, 4000, 11000); ok(hiss[w] > 0.6, w + ' /s/ 4-11 kHz share ' + hiss[w].toFixed(3)); }
  for (const w of ['zip', 'zoo', 'was', 'goes', 'because']) { hiss[w] = fricHi(w, 4000, 11000); ok(hiss[w] > 0.18, w + ' /z/ 4-11 kHz share ' + hiss[w].toFixed(3)); }
  for (const w of ['show', 'she', 'shoe']) { const v = fricHi(w, 2000, 7000), m = fricHi(w, 2500, 5000); ok(v > 0.6 && m > 0.45, w + ' /sh/ 2-7 kHz share ' + v.toFixed(3) + ', 2.5-5 kHz ' + m.toFixed(3)); }
  const firstVoiced = r => { const f = A.f0(r.samples, r.rate); return f.findIndex((v, i) => i > 3 && v > 0) * 10; };
  const pat = cw.renderWord(WP, 'pat', { hold: 0.3 }), bat = cw.renderWord(WP, 'bat', { hold: 0.3 });
  ok(firstVoiced(pat) - firstVoiced(bat) >= 30, 'voicing onset pat ' + firstVoiced(pat) + ' ms vs bat ' + firstVoiced(bat) + ' ms');
  // bat / bet / bit differ in F1 order.
  const f1 = w => cw.renderWord(WP, w, { hold: 0.3 }).f1;
  const [a, e, i] = ['bat', 'bet', 'bit'].map(f1);
  ok(a > e + 60 && e > i + 60, 'bat/bet/bit F1 ' + [a, e, i].map(Math.round));
  // A word-final stop releases without an added voiced vowel ("pat" ends unvoiced after the T).
  const fpat = A.f0(pat.samples, pat.rate), endV = fpat.slice(-15).filter(v => v > 0).length;
  ok(endV <= 3, 'no voiced tail after final stop (' + endV + ' voiced frames)');
};
