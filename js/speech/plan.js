// Windpipe speech: word plan. WP.speech.plan(text, phOverride?) ->
//   {text, ph, onset:[seg], nucleus:{seg, seg2|null}, coda:[seg]}, seg = {ph, ctrl (full frame), dur ms, burst}
// The nucleus is the last primary-stressed vowel (held while Z is down); everything before it (including
// earlier syllables, played quickly) is onset; everything after it is coda (played on release).
// Extra fields on segs beyond the contract: `stress` (vowels, 0/1/2).
(function () {
  'use strict';
  var G = typeof window !== 'undefined' ? window : globalThis;
  var WP = G.WP || (G.WP = {});
  var S = WP.speech || (WP.speech = {});

  var SHAPE_KEYS = ['tongueX', 'tongueY', 'lipOpen', 'lipRound'];
  var LEAN = 0.25;            // how far a consonant's own tongue/lip targets lean toward its vowel
  var ASP_MS = 45;            // aspiration after a voiceless stop before a stressed vowel (VOT)
  var ASP_MS_WEAK = 25;       // ... before an unstressed vowel
  var CODA_SIB = 1.15;        // coda s/z length factor (see tokenSegs)
  var ONSET_VOWEL_MS = [85, 120, 105]; // earlier-syllable vowels by stress 0/1/2

  // Tokens; unknown symbols are skipped (WP.speech.checkPhonemes reports them). Vowels typed without a stress
  // digit (user overrides): if some vowels have digits, the undigited ones are unstressed (0); if none do,
  // the stress pattern is copied from the word's own pronunciation when it has the same number of vowels,
  // else the first vowel is primary and the rest unstressed (so the first vowel is the held one).
  function parse(ph, text) {
    var toks = String(ph || '').toUpperCase().split(/[\s,]+/).filter(Boolean).map(function (t) {
      var m = /^([A-Z]+)([012])?$/.exec(t);
      if (!m || !S.PHONEMES[m[1]]) return null;
      var vowel = S.isVowel(m[1]);
      return { p: m[1], stress: vowel ? (m[2] == null ? null : +m[2]) : -1, vowel: vowel };
    }).filter(Boolean);
    var vs = toks.filter(function (t) { return t.vowel; });
    var undig = vs.filter(function (t) { return t.stress === null; });
    if (!undig.length) return toks;
    if (undig.length < vs.length) { undig.forEach(function (t) { t.stress = 0; }); return toks; }
    var ref = text != null && String(text).trim() && S.phonemes ? S.phonemes(text) : '';
    var rs = ref.split(' ').filter(function (q) { return /[012]$/.test(q); }).map(function (q) { return +q.slice(-1); });
    var useRef = rs.length === vs.length && rs.indexOf(1) >= 0;
    vs.forEach(function (t, i) { t.stress = useRef ? rs[i] : i === 0 ? 1 : 0; });
    return toks;
  }

  function shapeOf(vctrl) {
    var b = {};
    for (var i = 0; i < SHAPE_KEYS.length; i++) b[SHAPE_KEYS[i]] = vctrl[SHAPE_KEYS[i]];
    return b;
  }

  // Full ctrl for a consonant next to a vowel: unspecified shape keys come from the vowel (coarticulation);
  // specified tongue/lip keys lean a little toward the vowel.
  function consFrame(partial, vowelCtrl) {
    if (!vowelCtrl) return S.frame(partial);
    var f = S.frame(partial, shapeOf(vowelCtrl));
    for (var i = 0; i < SHAPE_KEYS.length; i++) {
      var k = SHAPE_KEYS[i];
      if (partial[k] != null && k !== 'lipOpen') f[k] = partial[k] + (vowelCtrl[k] - partial[k]) * LEAN;
    }
    return f;
  }

  function seg(ph, ctrl, dur, burst, stress) {
    var s = { ph: ph, ctrl: ctrl, dur: Math.round(dur), burst: !!burst };
    if (stress != null && stress >= 0) s.stress = stress;
    return s;
  }

  // Pick the held phoneme: last primary-stressed vowel, else last secondary, else the first vowel; words with
  // no vowel ("hmm", "shh", "psst") hold a syllabic nasal/liquid, else a fricative, else the last sound.
  function pickNucleus(toks) {
    var i, best = -1;
    for (i = 0; i < toks.length; i++) if (toks[i].vowel && toks[i].stress === 1) best = i;
    if (best < 0) for (i = 0; i < toks.length; i++) if (toks[i].vowel && toks[i].stress === 2) best = i;
    if (best < 0) for (i = 0; i < toks.length; i++) if (toks[i].vowel) { best = i; break; }
    if (best >= 0) return best;
    var prefs = [/^(M|N|NG|L|R)$/, /^(Z|ZH|V|DH)$/, /^(S|SH|F|TH|HH)$/, /^(W|Y|CH|JH)$/];
    for (var p = 0; p < prefs.length; p++) {
      for (i = toks.length - 1; i >= 0; i--) if (prefs[p].test(toks[i].p)) return i;
    }
    return toks.length - 1;
  }

  // Vowel ctrl used as the coarticulation context of token i: the next vowel in the word, else the previous.
  function contextVowel(toks, i) {
    var j;
    for (j = i + 1; j < toks.length; j++) if (toks[j].vowel) return S.PHONEMES[toks[j].p].ctrl;
    for (j = i - 1; j >= 0; j--) if (toks[j].vowel) { var e = S.PHONEMES[toks[j].p]; return e.ctrl2 || e.ctrl; }
    return null;
  }

  // Segments for a non-nucleus token.
  function tokenSegs(toks, i, inOnset) {
    var t = toks[i], e = S.PHONEMES[t.p], out = [];
    if (t.vowel) {
      var d = inOnset ? ONSET_VOWEL_MS[t.stress] : (t.stress === 1 ? e.dur * 1.2 : t.stress === 2 ? e.dur : e.dur * 0.9);
      if (e.ctrl2) {
        out.push(seg(t.p, S.frame(e.ctrl), d * 0.5, false, t.stress));
        out.push(seg(t.p, S.frame(e.ctrl2), d * 0.5, false, t.stress));
      } else out.push(seg(t.p, S.frame(e.ctrl), d, false, t.stress));
      return out;
    }
    var v = contextVowel(toks, i);
    if (t.p === 'HH') {
      // h takes the whole shape of the following vowel.
      out.push(seg(t.p, S.frame(e.ctrl, v), e.dur, false));
      return out;
    }
    if (e.type === 'affric') {
      out.push(seg(t.p, consFrame(e.ctrl, v), e.dur * 0.4, true));
      out.push(seg(t.p, consFrame(e.ctrl2, v), e.dur * 0.6, false));
      return out;
    }
    // Coda s/z a little longer: the tongue and lips are still leaving the vowel (e.g. the rounded high-back
    // OW of "goes") during the first part, so a short sibilant spends most of its time in transition
    // (measured coda /z/ 4-11 kHz share .20 -> ~.27 for goes/because).
    var cd = !inOnset && /^(S|Z)$/.test(t.p) ? e.dur * CODA_SIB : e.dur;
    out.push(seg(t.p, consFrame(e.ctrl, v), cd, e.burst));
    // Voiceless stop straight into a vowel (not after s: "spin" is unaspirated): aspiration interval.
    var next = toks[i + 1], prev = toks[i - 1];
    if (/^(P|T|K)$/.test(t.p) && next && next.vowel && !(prev && prev.p === 'S')) {
      var asp = S.frame({ voice: 0, asp: 0.6, fric: 0, tipClose: 0, backClose: 0, velum: 0 }, S.PHONEMES[next.p].ctrl);
      out.push(seg(t.p, asp, next.stress === 1 ? ASP_MS : ASP_MS_WEAK, false));
    }
    return out;
  }

  S.plan = function (text, phOverride) {
    var ph = phOverride && String(phOverride).trim() ? String(phOverride).trim().toUpperCase() : S.phonemes(text);
    var toks = parse(ph, phOverride && String(phOverride).trim() ? text : null);
    if (!toks.length) toks = [{ p: 'AH', stress: 1, vowel: true }];
    var n = pickNucleus(toks), i;
    var onset = [], coda = [];
    for (i = 0; i < n; i++) onset = onset.concat(tokenSegs(toks, i, true));
    for (i = n + 1; i < toks.length; i++) coda = coda.concat(tokenSegs(toks, i, false));
    var nt = toks[n], ne = S.PHONEMES[nt.p], nucleus;
    if (nt.vowel) {
      nucleus = { seg: seg(nt.p, S.frame(ne.ctrl), ne.dur, false, nt.stress),
        seg2: ne.ctrl2 ? seg(nt.p, S.frame(ne.ctrl2), ne.dur, false, nt.stress) : null };
    } else {
      // Held consonant (hmm, shh): its own shape, coloured by the neutral vowel; affricates hold the release.
      var c = ne.ctrl2 || ne.ctrl;
      nucleus = { seg: seg(nt.p, S.frame(c, S.NEUTRAL), ne.dur, false), seg2: null };
    }
    return { text: String(text == null ? '' : text), ph: toks.map(function (t) { return t.p + (t.vowel ? t.stress : ''); }).join(' '),
      onset: onset, nucleus: nucleus, coda: coda };
  };
})();
