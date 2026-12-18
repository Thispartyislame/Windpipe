// Windpipe speech: phoneme table. Each ARPAbet phoneme -> articulator targets (the `ctrl` frame from the
// contract in CLAUDE.md), type, typical duration and burst flag. Diphthongs and affricates have `ctrl2`
// (end target / fricative release). `ctrl` is partial: keys left out are free to coarticulate (plan.js fills
// them from the neighbouring vowel, then NEUTRAL).
//
// Vowel targets were tuned by rendering each vowel through WP.voice.renderOffline and measuring
// WP.analyze.formants (see tools/check-words.js); the measured F1/F2 are noted per vowel.
(function () {
  'use strict';
  var G = typeof window !== 'undefined' ? window : globalThis;
  var WP = G.WP || (G.WP = {});
  var S = WP.speech || (WP.speech = {});

  S.CTRL_KEYS = ['tongueX', 'tongueY', 'lipOpen', 'lipRound', 'tipPlace', 'tipClose', 'backClose', 'velum',
    'voice', 'fric', 'asp'];
  S.NEUTRAL = { tongueX: 0.5, tongueY: 0.5, lipOpen: 0.6, lipRound: 0.2, tipPlace: 0.5, tipClose: 0,
    backClose: 0, velum: 0, voice: 1, fric: 0, asp: 0 };

  function V(x, y, lo, lr, extra) {
    var c = { tongueX: x, tongueY: y, lipOpen: lo, lipRound: lr, tipClose: 0, backClose: 0, velum: 0, voice: 1, fric: 0, asp: 0 };
    for (var k in extra) c[k] = extra[k];
    return c;
  }
  var P = {};
  // ---- vowels. TUNED values are [tongueX, tongueY, lipOpen, lipRound] per vowel ('XX.1' / 'XX.2' = diphthong
  // start / end), written by `node tools/tune-vowels.js --write`, which renders each vowel through the voice DSP
  // and fits the measured F1/F2 to textbook adult male values (comments: target -> measured).
  // <tuned>
  var TUNED = {
    IY: [0.91, 0.15, 0.98, 0.00],         // 270/2290 -> 270/2286
    IH: [0.68, 0.23, 0.96, 0.05],         // 390/1990 -> 391/1973
    EH: [0.97, 0.61, 1.00, 0.05],         // 530/1840 -> 527/1761
    AE: [1.00, 1.00, 0.94, 0.00],         // 660/1720 -> 665/1694
    AA: [0.00, 0.97, 0.65, 0.10],         // 730/1090 -> 731/1088
    AO: [0.00, 0.61, 0.82, 0.90],         // 570/840 -> 556/965
    UH: [0.00, 0.20, 0.59, 0.60],         // 440/1020 -> 439/1017
    UW: [0.05, 0.10, 0.65, 1.00],         // 300/870 -> 345/850 (hand-set by orchestrator; estimator unstable below lipOpen .65)
    AH: [0.10, 0.68, 0.50, 0.15],         // 640/1190 -> 637/1206
    'EY.1': [0.62, 0.36, 1.00, 0.05],     // 480/1960 -> 469/1803
    'EY.2': [0.69, 0.15, 1.00, 0.00],     // 330/2200 -> 323/2168
    'AY.1': [0.10, 0.88, 0.61, 0.10],     // 710/1250 -> 712/1247
    'AY.2': [0.67, 0.23, 1.00, 0.00],     // 400/2000 -> 400/1982
    'AW.1': [0.10, 0.88, 0.61, 0.10],     // 710/1250 -> 712/1247
    'AW.2': [0.07, 0.22, 0.69, 0.85],     // 450/1000 -> 450/997
    'OW.1': [0.00, 0.42, 0.54, 0.70],     // 500/900 -> 497/902
    'OW.2': [0.01, 0.17, 0.62, 0.95],     // 380/800 -> 381/802
    'OY.1': [0.00, 0.60, 0.78, 0.90],     // 560/860 -> 539/958
    'OY.2': [0.71, 0.30, 0.96, 0.00]     // 420/1900 -> 421/1900
  };
  // </tuned>
  function TV(key, extra) { var t = TUNED[key] || [0.5, 0.5, 0.6, 0.2]; return V(t[0], t[1], t[2], t[3], extra); }
  P.IY = { type: 'vowel', ctrl: TV('IY'), dur: 110 };
  P.IH = { type: 'vowel', ctrl: TV('IH'), dur: 90 };
  P.EH = { type: 'vowel', ctrl: TV('EH'), dur: 100 };
  P.AE = { type: 'vowel', ctrl: TV('AE'), dur: 120 };
  P.AA = { type: 'vowel', ctrl: TV('AA'), dur: 120 };
  P.AO = { type: 'vowel', ctrl: TV('AO'), dur: 120 };
  P.AH = { type: 'vowel', ctrl: TV('AH'), dur: 90 };
  P.UH = { type: 'vowel', ctrl: TV('UH'), dur: 90 };
  P.UW = { type: 'vowel', ctrl: TV('UW'), dur: 110 };
  // ER: tuned by hand (tip raised and retracted for r-colouring): 490/1350 -> ~480/1370; F3 stays ~2300, the
  // tube model cannot lower it to a real /r/'s ~1700.
  P.ER = { type: 'vowel', ctrl: V(0.3, 0.55, 0.5, 0.35, { tipPlace: 1, tipClose: 0.5 }), dur: 120 };
  // ---- diphthongs: ctrl = start, ctrl2 = end target.
  P.EY = { type: 'diph', ctrl: TV('EY.1'), ctrl2: TV('EY.2'), dur: 140 };
  P.AY = { type: 'diph', ctrl: TV('AY.1'), ctrl2: TV('AY.2'), dur: 160 };
  P.AW = { type: 'diph', ctrl: TV('AW.1'), ctrl2: TV('AW.2'), dur: 160 };
  P.OW = { type: 'diph', ctrl: TV('OW.1'), ctrl2: TV('OW.2'), dur: 140 };
  P.OY = { type: 'diph', ctrl: TV('OY.1'), ctrl2: TV('OY.2'), dur: 170 };

  // ---- stops: closure target; the voice releases with a burst when moving to the next target.
  P.P = { type: 'stop', ctrl: { lipOpen: 0, voice: 0, tipClose: 0, backClose: 0, velum: 0, fric: 0, asp: 0 }, dur: 70, burst: true };
  P.B = { type: 'stop', ctrl: { lipOpen: 0, voice: 1, tipClose: 0, backClose: 0, velum: 0, fric: 0, asp: 0 }, dur: 60, burst: true };
  P.T = { type: 'stop', ctrl: { tipPlace: 0.5, tipClose: 1, voice: 0, backClose: 0, velum: 0, fric: 0, asp: 0 }, dur: 65, burst: true };
  P.D = { type: 'stop', ctrl: { tipPlace: 0.5, tipClose: 1, voice: 1, backClose: 0, velum: 0, fric: 0, asp: 0 }, dur: 55, burst: true };
  P.K = { type: 'stop', ctrl: { backClose: 1, tipClose: 0, voice: 0, velum: 0, fric: 0, asp: 0 }, dur: 70, burst: true };
  P.G = { type: 'stop', ctrl: { backClose: 1, tipClose: 0, voice: 1, velum: 0, fric: 0, asp: 0 }, dur: 60, burst: true };
  // ---- nasals: closure + velum open, voiced.
  P.M = { type: 'nasal', ctrl: { lipOpen: 0, velum: 1, voice: 1, tipClose: 0, backClose: 0, fric: 0, asp: 0 }, dur: 75 };
  P.N = { type: 'nasal', ctrl: { tipPlace: 0.5, tipClose: 1, velum: 1, voice: 1, backClose: 0, fric: 0, asp: 0 }, dur: 70 };
  P.NG = { type: 'nasal', ctrl: { backClose: 1, velum: 1, voice: 1, tipClose: 0, fric: 0, asp: 0 }, dur: 80 };
  // ---- fricatives: narrow constriction (just short of closure) + turbulence. Every fricative sets its own lips:
  // left free, a rounded neighbour (sue, goes) would narrow and lengthen the front cavity and filter the hiss
  // away (measured 4-11 kHz share for /s/ in "sue" .03 -> .49 once S keeps spread, open lips). SH/ZH keep
  // their own (milder) rounding and a raised front tongue body: with lipOpen .35 / round .7 the lips became
  // the tighter outlet next to OW/UW and "show" had almost no 2-7 kHz hiss (.06 -> .53; she .39 -> .74).
  // After the noise-colour rework: SH tip .85, round .3, open .6 (peak 2.2 -> 3 kHz, 2.5-5k share .2 -> .85);
  // S/Z tip .4 plus their own fronted, raised tongue body so a coda s/z does not inherit a back tongue
  // ("goes" peak 3.7 -> 4.9 kHz); Z fric .6 so it sits ~4-6 dB under the vowel instead of ~1-2. Voiced fricatives: voicing cuts the turbulence flow in the DSP (flow = 1 - .55*voice
  // outside the open phase), so they trade some voicing for noise: zip /z/ 4-11 kHz share .05 -> ~.3.
  P.F = { type: 'fric', ctrl: { lipOpen: 0.06, lipRound: 0, voice: 0, fric: 0.75, tipClose: 0, backClose: 0, velum: 0, asp: 0 }, dur: 100 };
  P.V = { type: 'fric', ctrl: { lipOpen: 0.07, lipRound: 0, voice: 0.55, fric: 0.7, tipClose: 0, backClose: 0, velum: 0, asp: 0 }, dur: 70 };
  P.TH = { type: 'fric', ctrl: { tipPlace: 0, tipClose: 0.9, lipOpen: 0.8, lipRound: 0.05, voice: 0, fric: 0.6, backClose: 0, velum: 0, asp: 0 }, dur: 95 };
  P.DH = { type: 'fric', ctrl: { tipPlace: 0, tipClose: 0.88, lipOpen: 0.8, lipRound: 0.05, voice: 0.6, fric: 0.6, backClose: 0, velum: 0, asp: 0 }, dur: 55 };
  P.S = { type: 'fric', ctrl: { tipPlace: 0.4, tipClose: 0.92, tongueX: 0.8, tongueY: 0.3, lipOpen: 0.85, lipRound: 0, voice: 0, fric: 0.8, backClose: 0, velum: 0, asp: 0 }, dur: 110 };
  P.Z = { type: 'fric', ctrl: { tipPlace: 0.4, tipClose: 0.92, tongueX: 0.8, tongueY: 0.3, lipOpen: 0.85, lipRound: 0, voice: 0.45, fric: 0.6, backClose: 0, velum: 0, asp: 0 }, dur: 85 };
  P.SH = { type: 'fric', ctrl: { tipPlace: 0.85, tipClose: 0.9, tongueX: 0.7, tongueY: 0.4, lipRound: 0.3, lipOpen: 0.6, voice: 0, fric: 0.9, backClose: 0, velum: 0, asp: 0 }, dur: 115 };
  P.ZH = { type: 'fric', ctrl: { tipPlace: 0.85, tipClose: 0.9, tongueX: 0.7, tongueY: 0.4, lipRound: 0.3, lipOpen: 0.6, voice: 0.5, fric: 0.85, backClose: 0, velum: 0, asp: 0 }, dur: 85 };
  // ---- affricates: stop closure (ctrl, burst) then fricative release (ctrl2).
  P.CH = { type: 'affric', ctrl: { tipPlace: 0.9, tipClose: 1, tongueX: 0.7, tongueY: 0.4, lipRound: 0.5, lipOpen: 0.5, voice: 0, fric: 0, backClose: 0, velum: 0, asp: 0 },
    ctrl2: { tipPlace: 0.85, tipClose: 0.9, tongueX: 0.7, tongueY: 0.4, lipRound: 0.3, lipOpen: 0.6, voice: 0, fric: 1, backClose: 0, velum: 0, asp: 0 }, dur: 130, burst: true };
  P.JH = { type: 'affric', ctrl: { tipPlace: 0.9, tipClose: 1, tongueX: 0.7, tongueY: 0.4, lipRound: 0.5, lipOpen: 0.5, voice: 1, fric: 0, backClose: 0, velum: 0, asp: 0 },
    ctrl2: { tipPlace: 0.85, tipClose: 0.9, tongueX: 0.7, tongueY: 0.4, lipRound: 0.3, lipOpen: 0.6, voice: 0.6, fric: 0.8, backClose: 0, velum: 0, asp: 0 }, dur: 110, burst: true };
  // ---- approximants: partial constrictions, voiced.
  P.L = { type: 'approx', ctrl: { tipPlace: 0.45, tipClose: 0.82, tongueX: 0.4, tongueY: 0.45, voice: 1, fric: 0, backClose: 0, velum: 0, asp: 0 }, dur: 65 };
  P.R = { type: 'approx', ctrl: { tipPlace: 1, tipClose: 0.65, tongueX: 0.3, tongueY: 0.5, lipRound: 0.55, lipOpen: 0.4, voice: 1, fric: 0, backClose: 0, velum: 0, asp: 0 }, dur: 70 };
  P.W = { type: 'approx', ctrl: { tongueX: 0.15, tongueY: 0.15, lipOpen: 0.15, lipRound: 1, voice: 1, tipClose: 0, fric: 0, backClose: 0, velum: 0, asp: 0 }, dur: 65 };
  P.Y = { type: 'approx', ctrl: { tongueX: 0.8, tongueY: 0.02, lipOpen: 0.6, lipRound: 0, voice: 1, tipClose: 0, fric: 0, backClose: 0, velum: 0, asp: 0 }, dur: 60 };
  // ---- h: open tract shaped like the next vowel, aspiration noise at the glottis, no voicing.
  P.HH = { type: 'h', ctrl: { voice: 0, asp: 1, fric: 0, tipClose: 0, backClose: 0, velum: 0 }, dur: 75 };

  for (var k in P) if (P[k].burst === undefined) P[k].burst = false;
  // Rest frame for after a word's coda: neutral shape, voicing off (so a final stop releases without an
  // added "uh"), lips a little open.
  S.REST = { tongueX: 0.5, tongueY: 0.5, lipOpen: 0.5, lipRound: 0.2, tipPlace: 0.5, tipClose: 0, backClose: 0,
    velum: 0, voice: 0, fric: 0, asp: 0 };
  S.PHONEMES = P;

  // Full ctrl frame: NEUTRAL, then `base` (e.g. the neighbouring vowel), then the phoneme's own targets.
  S.frame = function (partial, base) {
    var f = {}, i, key;
    for (i = 0; i < S.CTRL_KEYS.length; i++) {
      key = S.CTRL_KEYS[i];
      f[key] = partial && partial[key] != null ? partial[key] : base && base[key] != null ? base[key] : S.NEUTRAL[key];
    }
    return f;
  };
})();
