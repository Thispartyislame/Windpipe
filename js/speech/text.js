// Windpipe speech: lyrics -> words, word -> ARPAbet phonemes (CMU dictionary, morphology, letter-to-sound).
// Classic script on the global WP. Exposes WP.speech.lyrics(text), WP.speech.phonemes(word),
// WP.speech.numberWords(str), WP.speech.letterToSound(word), WP.speech.fold(str) (accents -> plain letters),
// WP.speech.checkPhonemes(str) -> {ok, bad:[tokens]}, WP.speech.LYRIC_PRON (sung-lyric pronunciations that
// win over the dictionary: heteronyms, vocables, lyric spellings).
(function () {
  'use strict';
  var G = typeof window !== 'undefined' ? window : globalThis;
  var WP = G.WP || (G.WP = {});
  var S = WP.speech || (WP.speech = {});

  var VOWELS = { AA: 1, AE: 1, AH: 1, AO: 1, AW: 1, AY: 1, EH: 1, ER: 1, EY: 1, IH: 1, IY: 1, OW: 1, OY: 1, UH: 1, UW: 1 };
  S.isVowel = function (p) { return !!VOWELS[String(p).replace(/[0-9]/g, '')]; };

  // Accented and special letters -> plain ASCII letters (cafe, naive, uber), so they are not deleted.
  var LIG = { '\u00df': 'ss', '\u00e6': 'ae', '\u00f8': 'o', '\u0153': 'oe', '\u0142': 'l', '\u0111': 'd', '\u00f0': 'd', '\u00fe': 'th', '\u0131': 'i' };
  S.fold = function (str) {
    return String(str == null ? '' : str).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[\u00df\u00e6\u00f8\u0153\u0142\u0111\u00f0\u00fe\u0131]/g, function (c) { return LIG[c]; });
  };

  // ---------------------------------------------------------------- sung-lyric pronunciations
  // Consulted before the dictionary (CMU lists heteronyms in no useful order: its first "tears" is T EH1 R Z).
  // Picks the reading most common in song lyrics. "close" stays CMU's K L OW1 S (adjective: so close, close to
  // me, hold me close); "closed"/"closing" are verbs in the dictionary already.
  S.LYRIC_PRON = {
    // heteronyms
    tears: 'T IH1 R Z', tear: 'T IH1 R', teary: 'T IH1 R IY0', live: 'L IH1 V', lives: 'L AY1 V Z',
    wind: 'W IH1 N D', wound: 'W UW1 N D', read: 'R IY1 D', lead: 'L IY1 D', bass: 'B EY1 S', sow: 'S OW1',
    use: 'Y UW1 Z',
    // vocables (stretched spellings are reduced to these, see vocable())
    o: 'OW1', oh: 'OW1', ohh: 'OW1', ooh: 'UW1', oo: 'UW1', ah: 'AA1', ahh: 'AA1', aah: 'AA1', aw: 'AO1',
    whoa: 'W OW1', woah: 'W OW1', wo: 'W OW1', woo: 'W UW1', whoo: 'W UW1', hoo: 'HH UW1', yeah: 'Y AE1',
    yea: 'Y EH1', yeh: 'Y EH1', la: 'L AA1', na: 'N AA1', da: 'D AA1', ba: 'B AA1', sha: 'SH AA1', fa: 'F AA1',
    doo: 'D UW1', du: 'D UW1', dum: 'D AH1 M', hey: 'HH EY1', ay: 'AY1', ayy: 'EY1', eh: 'EH1', uh: 'AH1',
    uhh: 'AH1', huh: 'HH AH1', ha: 'HH AA1', hah: 'HH AA1', mm: 'M', mmm: 'M', hm: 'HH M', hmm: 'HH M',
    mhm: 'M HH M', shh: 'SH', sh: 'SH',
    // lyric spellings and contractions
    "'n'": 'AH0 N', "'n": 'AH0 N', "n'": 'AH0 N', "'em": 'AH0 M', "o'er": 'OW1 R', "ol'": 'OW1 L',
    "o'clock": 'AH0 K L AA1 K', whatcha: 'W AH1 CH AH0', watcha: 'W AH1 CH AH0', gotcha: 'G AA1 CH AH0',
    betcha: 'B EH1 CH AH0', lemme: 'L EH1 M IY0', cuz: 'K AH0 Z', "'cuz": 'K AH0 Z', "'round": 'R AW1 N D',
    // loanwords whose accents are folded away
    beyonce: 'B IY0 Y AA1 N S EY2', senorita: 'S EY2 N Y ER0 IY1 T AH0', pinata: 'P IY0 N Y AA1 T AH0',
    ole: 'OW0 L EY1'
  };
  function lyricHas(w) { return Object.prototype.hasOwnProperty.call(S.LYRIC_PRON, w); }

  // ---------------------------------------------------------------- numbers -> words
  var ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
    'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  var TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  var SCALES = [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
  var ORD = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };

  function under100(n) {
    if (n < 20) return [ONES[n]];
    var r = [TENS[Math.floor(n / 10)]];
    if (n % 10) r.push(ONES[n % 10]);
    return r;
  }
  function under1000(n) {
    var r = [];
    if (n >= 100) { r.push(ONES[Math.floor(n / 100)], 'hundred'); n %= 100; if (n) r.push('and'); }
    if (n || !r.length) r = r.concat(under100(n));
    return r;
  }
  function intWords(n) {
    if (n === 0) return ['zero'];
    var r = [];
    for (var i = 0; i < SCALES.length; i++) {
      if (n >= SCALES[i][0]) { r = r.concat(under1000(Math.floor(n / SCALES[i][0])), [SCALES[i][1]]); n %= SCALES[i][0]; }
    }
    if (n) { if (r.length && n < 100) r.push('and'); r = r.concat(under1000(n)); }
    return r;
  }
  function ordinal(words) {
    var w = words[words.length - 1], o;
    if (ORD[w]) o = ORD[w];
    else if (/y$/.test(w)) o = w.replace(/y$/, 'ieth');
    else o = w + 'th';
    return words.slice(0, -1).concat([o]);
  }
  // '2' -> ['two'], '1999' -> ['nineteen','ninety','nine'], '3.5' -> ['three','point','five'], '2nd' -> ['second']
  function plural(w) { return /y$/.test(w) ? w.slice(0, -1) + 'ies' : /x$/.test(w) ? w + 'es' : w + 's'; }
  // '10:30' -> ten thirty, '3:00' -> three o'clock, '7:05' -> seven oh five, '80s'/"'90s"/"50's" -> eighties,
  // '1960s' -> nineteen sixties.
  S.numberWords = function (str) {
    str = String(str).replace(/,(?=\d{3})/g, '');
    var m = /^(\d{1,2}):(\d{2})$/.exec(str);
    if (m) {
      var mm = +m[2];
      return intWords(+m[1]).concat(mm === 0 ? ["o'clock"] : mm < 10 ? ['oh', ONES[mm]] : under100(mm));
    }
    m = /^'?(\d+)'?s$/i.exec(str);
    if (m) { var ws = S.numberWords(m[1]); return ws.slice(0, -1).concat([plural(ws[ws.length - 1])]); }
    m = /^(\d+)(st|nd|rd|th)$/i.exec(str);
    if (m) return ordinal(intWords(+m[1]));
    m = /^(\d*)\.(\d+)$/.exec(str);
    if (m) return (m[1] ? intWords(+m[1]) : ['point']).concat(m[1] ? ['point'] : [], m[2].split('').map(function (d) { return ONES[+d]; }));
    if (!/^\d+$/.test(str)) return [str];
    if (str.length > 1 && str[0] === '0') return str.split('').map(function (d) { return d === '0' ? 'oh' : ONES[+d]; });
    var n = +str;
    // Years: 1100-1999 and 2010-2099 read as two pairs ("nineteen ninety nine").
    if (str.length === 4 && ((n >= 1100 && n < 2000) || (n >= 2010 && n < 2100)) && n % 100 !== 0) {
      var lo = n % 100;
      return under100(Math.floor(n / 100)).concat(lo < 10 ? ['oh', ONES[lo]] : under100(lo));
    }
    if (str.length === 4 && n >= 1100 && n < 2000 && n % 100 === 0) return under100(n / 100).concat(['hundred']);
    if (n > 999999999999) return str.split('').map(function (d) { return ONES[+d]; });
    return intWords(n);
  };

  // Word(s) for a token containing digits: whole-number forms first (numbers, ordinals, decimals, times,
  // decades), else digit runs and letter runs separately ('2nite' -> two, nite; 'b4' -> b, four).
  function spokenParts(tok) {
    tok = String(tok);
    var whole = tok.replace(/^'+(?!\d)|'+$/g, '');
    if (/^\d{1,2}:\d{2}$|^'?\d+'?s$|^\d[\d,]*(\.\d+)?$|^\d*\.\d+$|^\d+(st|nd|rd|th)$/i.test(whole)) return S.numberWords(whole);
    return tok.replace(/[:.,]/g, '').split(/(\d+)/).filter(Boolean).reduce(function (a, s) {
      return a.concat(/^\d+$/.test(s) ? S.numberWords(s) : [s.replace(/^'+|'+$/g, '')]);
    }, []).filter(Boolean);
  }

  // ---------------------------------------------------------------- lyrics -> words
  var SYMBOL_WORDS = { '&': 'and', '+': 'plus', '%': 'percent', '@': 'at' };
  // Returns [{text, display, brk}]: text = lowercase word for sound (letters and apostrophes), display =
  // the original word with its punctuation, brk = a phrase break (line break or '/') follows it.
  S.lyrics = function (input) {
    var out = [];
    var src = String(input == null ? '' : input).replace(/[\u2018\u2019\u02BC\u0060\u00B4]/g, "'")
      .replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, ' - ').replace(/\r\n?/g, '\n')
      // Section labels ([Verse 1], [Chorus: Steve]) and repeat marks ((x2), (2x), x3) are not sung.
      .replace(/\[[^\]\n]*\]/g, ' ').replace(/\(\s*(?:[x\u00d7]\s*\d+|\d+\s*[x\u00d7])\s*\)/gi, ' ')
      .replace(/(^|[\s\/])(?:[x\u00d7]\d{1,2}|\d{1,2}[x\u00d7])(?=[\s\/]|$)/gi, '$1');
    var pendingLead = '';
    function markBreak() {
      if (out.length) out[out.length - 1].brk = true;
    }
    function push(text, display) {
      out.push({ text: text, display: pendingLead + display, brk: false });
      pendingLead = '';
    }
    // Split into tokens and break markers.
    var re = /(\n|\/)|([^\s\/]+)/g, m;
    while ((m = re.exec(src))) {
      if (m[1]) { markBreak(); continue; }
      var tok = m[2];
      // Hyphenated words become separate steps; the hyphen stays on the first part's display.
      var pieces = tok.split(/(?<=[\p{L}\p{N}'])-(?=[\p{L}\p{N}])/u);
      for (var p = 0; p < pieces.length; p++) addToken(pieces[p] + (p < pieces.length - 1 ? '-' : ''));
    }
    function addToken(tok) {
      var core = /^([^\p{L}\p{N}']*)(.*?)([^\p{L}\p{N}']*)$/u.exec(tok);
      var lead = core[1], body = core[2], trail = core[3];
      // Lone symbols that are words.
      if (!body && SYMBOL_WORDS[tok]) { push(SYMBOL_WORDS[tok], tok); return; }
      // Apostrophes only kept when inside the word, or a known leading/trailing form ('cause, goin').
      var cleaned = S.fold(body).replace(/[^a-z0-9':.,]/g, '').replace(/[.,](?!\d)|(^|[^\d])[.,:]/g, '$1');
      if (!/[a-z0-9]/.test(cleaned)) {
        // Punctuation only: attach to the previous word (or the next one).
        if (out.length) out[out.length - 1].display += tok; else pendingLead += tok;
        return;
      }
      // Numbers (possibly with letters like 2nd, or decimals): spelled out, one step per word.
      if (/\d/.test(cleaned)) {
        var parts = spokenParts(cleaned);
        for (var i = 0; i < parts.length; i++) {
          var disp = parts.length === 1 ? lead + body + trail : (i === 0 ? lead : '') + parts[i] + (i === parts.length - 1 ? trail : '');
          push(parts[i], disp);
        }
        return;
      }
      var text = cleaned.replace(/[:.,]/g, '');
      if (/^'|'$/.test(text) && !lyricHas(text) && !(WP.dict && WP.dict.has(text)) && !/in'$/.test(text)) text = text.replace(/^'+|'+$/g, '');
      // A trailing quote/apostrophe used as punctuation (e.g. 'hello') counts as punctuation.
      push(text, lead + body + trail);
    }
    if (pendingLead && out.length) out[out.length - 1].display += pendingLead;
    return out;
  };

  // ---------------------------------------------------------------- word -> phonemes
  var cache = new Map();
  function look(w) {
    if (lyricHas(w)) return S.LYRIC_PRON[w];
    return WP.dict && WP.dict.lookup ? WP.dict.lookup(w) : null;
  }
  // Stretched sung spellings: "ohhh", "oooh", "yeahhh", "heyyy", "sooo", "babyyy". Runs of 3+ letters are cut
  // to 2, then to 1, and a doubled final h to one, until a lyric/dictionary word matches.
  function vocable(w) {
    if (!/(.)\1\1|hh$/.test(w)) return null;
    var two = w.replace(/(.)\1{2,}/g, '$1$1'), one = w.replace(/(.)\1+/g, '$1');
    var tries = [two, two.replace(/hh$/, 'h'), one];
    for (var i = 0; i < tries.length; i++) { var r = look(tries[i]); if (r) return r; }
    return null;
  }
  function lastPh(ph) { var a = ph.split(' '); return a[a.length - 1].replace(/[0-9]/g, ''); }
  function addS(ph) {
    var l = lastPh(ph);
    if (/^(S|Z|SH|ZH|CH|JH)$/.test(l)) return ph + ' IH0 Z';
    if (/^(P|T|K|F|TH)$/.test(l)) return ph + ' S';
    return ph + ' Z';
  }
  function addEd(ph) {
    var l = lastPh(ph);
    if (/^(T|D)$/.test(l)) return ph + ' IH0 D';
    if (/^(P|K|F|TH|S|SH|CH)$/.test(l)) return ph + ' T';
    return ph + ' D';
  }
  // Base candidates for a suffix: "making" -> make, "running" -> run, "tried" -> try.
  function bases(stem) {
    var r = [stem, stem + 'e'];
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) r.push(stem.slice(0, -1));
    if (/i$/.test(stem)) r.push(stem.slice(0, -1) + 'y');
    return r;
  }
  var SUFFIXES = [
    ['ing', function (p) { return p + ' IH0 NG'; }],
    ['ed', addEd], ['es', addS], ['s', addS],
    ['er', function (p) { return p + ' ER0'; }], ['ers', function (p) { return p + ' ER0 Z'; }],
    ['est', function (p) { return p + ' AH0 S T'; }], ['ly', function (p) { return p + ' L IY0'; }],
    ['ness', function (p) { return p + ' N AH0 S'; }], ['ful', function (p) { return p + ' F AH0 L'; }],
    ['less', function (p) { return p + ' L AH0 S'; }], ['y', function (p) { return p + ' IY0'; }],
    ['in\'', function (p) { return p + ' IH0 N'; }]
  ];
  function morph(w) {
    for (var i = 0; i < SUFFIXES.length; i++) {
      var suf = SUFFIXES[i][0];
      if (w.length > suf.length + 2 && w.slice(-suf.length) === suf) {
        var b = bases(w.slice(0, -suf.length));
        for (var j = 0; j < b.length; j++) { var p = look(b[j]); if (p) return SUFFIXES[i][1](p); }
      }
    }
    // Compounds: two dictionary words ("moonlight", "starfire").
    for (var k = w.length - 3; k >= 3; k--) {
      var a = look(w.slice(0, k)), c = a && look(w.slice(k));
      if (a && c) {
        var joined = (a + ' ' + c.replace(/1/g, '2')).split(' ');
        return joined.filter(function (q, j) { return j === 0 || S.isVowel(q) || q !== joined[j - 1]; }).join(' ');
      }
    }
    return null;
  }

  // ARPAbet with stress digits for one word. Dictionary first, then forms of dictionary words, then rules.
  S.phonemes = function (word) {
    var w = S.fold(String(word == null ? '' : word).replace(/[\u2018\u2019]/g, "'")).replace(/[^a-z0-9':]/g, '');
    if (!/^\d{1,2}:\d{2}$/.test(w)) w = w.replace(/:/g, '');
    if (cache.has(w)) return cache.get(w);
    var r = null;
    if (/\d/.test(w)) {
      r = spokenParts(w).map(function (p) { return /\d/.test(p) ? '' : S.phonemes(p); }).filter(Boolean).join(' ');
    } else if (w) {
      r = look(w);
      if (!r) r = vocable(w);
      var bare = w.replace(/^'+|'+$/g, '');
      if (!r && /in'$/.test(w)) { var g = look(w.slice(0, -1) + 'g'); if (g) r = g.replace(/NG$/, 'N'); }
      if (!r && bare !== w) r = look(bare);
      if (!r && /'s$/.test(bare)) { var b = S.phonemes(bare.slice(0, -2)); if (b) r = addS(b); }
      if (!r && /s'$/.test(w)) r = look(bare);
      bare = bare.replace(/'/g, '');
      if (!r) r = look(bare);
      if (!r && bare) r = morph(bare);
      if (!r && bare) r = S.letterToSound(bare);
    }
    r = r || '';
    cache.set(w, r);
    return r;
  };

  // Validate a user phoneme override: every token must be an ARPAbet symbol, optionally with a stress digit.
  // -> {ok, bad: [unknown tokens as typed]}. plan() skips bad tokens; the UI can show `bad`.
  S.checkPhonemes = function (str) {
    var bad = String(str == null ? '' : str).split(/[\s,]+/).filter(Boolean).filter(function (t) {
      var m = /^([A-Za-z]+)([012])?$/.exec(t);
      return !m || !(S.PHONEMES && S.PHONEMES[m[1].toUpperCase()]);
    });
    return { ok: bad.length === 0, bad: bad };
  };

  // ---------------------------------------------------------------- letter-to-sound rules
  // Each rule: [left context regex (tested on the text before), letters, right context regex (tested on
  // the text after), phonemes]. Words are padded with spaces so ' ' marks a word edge. First match wins.
  // Context shorthands expanded below: V vowel letter, C consonant letter, F front vowel (e i y).
  function R(l, m, r, p) {
    function ex(s) { return s.replace(/V/g, '[aeiouy]').replace(/C/g, '[b-df-hj-np-tv-xz]').replace(/F/g, '[eiy]'); }
    return [l ? new RegExp(ex(l) + '$') : null, m, r ? new RegExp('^' + ex(r)) : null, p];
  }
  var RULES = {
    a: [R(' ', 'are', ' ', 'AA R'), R('', 'aa', '', 'AA'), R('', 'air', '', 'EH R'), R('', 'augh', '', 'AO'), R('', 'ai', '', 'EY'), R('', 'ay', '', 'EY'),
      R('', 'au', '', 'AO'), R('', 'aw', '', 'AO'), R('', 'are', '', 'EH R'), R('w', 'ar', '', 'AO R'),
      R('', 'ar', '', 'AA R'), R('', 'all', '', 'AO L'), R('', 'alk', '', 'AO K'), R('', 'alm', '', 'AA M'),
      R('wh?|qu', 'a', 'C', 'AA'), R('', 'a', 'C(e ?|es |ed |er|ing|ion|ble)', 'EY'), R('C', 'a', ' ', 'AH'),
      R(' ', 'a', ' ', 'AH'), R('', 'a', '', 'AE')],
    b: [R('m', 'b', ' ', ''), R('', 'bb', '', 'B'), R('', 'b', '', 'B')],
    c: [R('', 'ch', '', 'CH'), R('', 'ck', '', 'K'), R('', 'cc', 'F', 'K S'), R('', 'cc', '', 'K'),
      R('', 'cia', '', 'SH AH'), R('', 'cio', '', 'SH AH'), R('', 'c', 'F', 'S'), R('', 'c', '', 'K')],
    d: [R('', 'dg', 'e', 'JH'), R('', 'dj', '', 'JH'), R('', 'dd', '', 'D'), R('', 'd', '', 'D')],
    e: [R(' C*', 'e', ' ', 'IY'), R('', 'eigh', '', 'EY'), R('', 'ee', '', 'IY'), R('', 'ea', 'r', 'IH'),
      R('', 'ea', '', 'IY'), R('', 'ei', '', 'EY'), R('', 'ey', ' ', 'IY'), R('', 'ey', '', 'EY'),
      R('', 'ew', '', 'UW'), R('', 'eu', '', 'UW'), R('(ch|sh|s|z|x|c|g)', 'es', ' ', 'IH Z'),
      R('V.*C', 'es', ' ', 'Z'), R('[td]', 'ed', ' ', 'IH D'), R('V.*[pkfsx]|V.*ch|V.*sh', 'ed', ' ', 'T'),
      R('V.*C', 'ed', ' ', 'D'), R('V.*C', 'e', ' ', ''), R('V.*C', 'e', 'ly ', ''), R('V.*C', 'e', 'ment', ''),
      R('V.*C', 'e', 'ful', ''), R('', 'er', '', 'ER'), R('', 'e', 'Ce ', 'IY'), R('', 'e', '', 'EH')],
    f: [R('', 'ff', '', 'F'), R('', 'f', '', 'F')],
    g: [R(' ', 'gn', '', 'N'), R('', 'gn', ' ', 'N'), R('', 'gh', ' ', ''), R(' ', 'gh', '', 'G'),
      R('V', 'gh', 'C', ''), R('', 'gg', '', 'G'), R(' ', 'g', '(et|ive|ift|irl|ear)', 'G'),
      R('', 'g', 'F', 'JH'), R('', 'g', '', 'G')],
    h: [R('', 'h', 'V', 'HH'), R('', 'h', '', '')],
    i: [R('', 'igh', '', 'AY'), R('V.*C', 'ive', ' ', 'IH V'), R('', 'ie', ' ', 'AY'), R('', 'ie', '', 'IY'), R('', 'ir', '', 'ER'),
      R('', 'ind', ' ', 'AY N D'), R('', 'ild', ' ', 'AY L D'), R('', 'ing', '', 'IH NG'),
      R('', 'i', 'C(e ?|es |ed |er|ing)', 'AY'), R('C', 'i', ' ', 'IY'), R(' ', 'i', ' ', 'AY'),
      R('', 'i', 'V', 'IY'), R('', 'i', '', 'IH')],
    j: [R('', 'j', '', 'JH')],
    k: [R(' ', 'kn', '', 'N'), R('', 'k', '', 'K')],
    l: [R('C', 'le', ' ', 'AH L'), R('', 'll', '', 'L'), R('', 'l', '', 'L')],
    m: [R('', 'mm', '', 'M'), R('', 'm', '', 'M')],
    n: [R('', 'ng', '', 'NG'), R('', 'nk', '', 'NG K'), R('', 'nn', '', 'N'), R('', 'n', '', 'N')],
    o: [R('', 'ous', ' ', 'AH S'), R('', 'ough', 't', 'AO'), R('', 'ough', '', 'OW'), R('', 'ould', '', 'UH D'), R('', 'ook', '', 'UH K'),
      R('', 'oo', 'r', 'AO'), R('', 'oo', '', 'UW'), R('', 'ou', '', 'AW'), R('', 'ow', 'n', 'AW'),
      R('', 'ow', '', 'OW'), R('', 'oy', '', 'OY'), R('', 'oi', '', 'OY'), R('', 'oa', '', 'OW'),
      R('', 'oe', ' ', 'OW'), R('', 'or', '', 'AO R'), R('', 'old', '', 'OW L D'), R('', 'ost', ' ', 'OW S T'),
      R('', 'o', 'C(e ?|es |ed |er|ing)', 'OW'), R('', 'o', ' ', 'OW'), R('', 'o', '', 'AA')],
    p: [R('', 'ph', '', 'F'), R('', 'pp', '', 'P'), R(' ', 'ps', '', 'S'), R('', 'p', '', 'P')],
    q: [R('', 'qu', '', 'K W'), R('', 'q', '', 'K')],
    r: [R(' ', 'rh', '', 'R'), R('', 'rr', '', 'R'), R('', 'r', '', 'R')],
    s: [R('', 'sh', '', 'SH'), R('', 'ssion', '', 'SH AH N'), R('', 'sion', '', 'ZH AH N'), R('', 'ss', '', 'S'), R('', 'sure', '', 'ZH ER'),
      R('V', 's', 'V', 'Z'), R('[aeioubdglmnrvw]', 's', ' ', 'Z'), R('', 's', '', 'S')],
    t: [R('', 'tch', '', 'CH'), R('', 'tion', '', 'SH AH N'), R('', 'ture', '', 'CH ER'), R('', 'th', '', 'TH'),
      R('', 'tt', '', 'T'), R('', 't', '', 'T')],
    u: [R('', 'ur', '', 'ER'), R('', 'ue', ' ', 'UW'), R('', 'ui', '', 'UW'), R('[bpf]', 'u', '(ll|sh)', 'UH'),
      R('', 'u', 'C(e ?|es |ed |er|ing)', 'UW'), R('', 'u', ' ', 'UW'), R('', 'u', '', 'AH')],
    v: [R('', 'v', '', 'V')],
    w: [R(' ', 'wr', '', 'R'), R('', 'wh', '', 'W'), R('V', 'w', '', ''), R('', 'w', '', 'W')],
    x: [R(' ', 'x', '', 'Z'), R('', 'x', '', 'K S')],
    y: [R(' ', 'y', 'V', 'Y'), R(' C+', 'y', ' ', 'AY'), R('C', 'y', 'C(e ?|es |ed |er|ing)', 'AY'), R('V.*C', 'y', ' ', 'IY'), R('C', 'y', 'C', 'IH'),
      R('', 'y', 'V', 'Y'), R('', 'y', '', 'IY')],
    z: [R('', 'zz', '', 'Z'), R('', 'z', '', 'Z')]
  };
  var UNSTRESSED_PREFIX = /^(a|be|de|re|con|com|ex|for|pre|pro|un|dis|mis)[b-df-hj-np-tv-z]/;

  S.letterToSound = function (word) {
    var w = ' ' + String(word).toLowerCase().replace(/[^a-z]/g, '') + ' ';
    var out = [];
    for (var i = 1; i < w.length - 1;) {
      var rules = RULES[w[i]], done = false;
      for (var k = 0; rules && k < rules.length; k++) {
        var rl = rules[k], m = rl[1];
        if (w.substr(i, m.length) !== m) continue;
        if (rl[0] && !rl[0].test(w.slice(0, i))) continue;
        if (rl[2] && !rl[2].test(w.slice(i + m.length))) continue;
        if (rl[3]) out.push.apply(out, rl[3].split(' '));
        i += m.length; done = true; break;
      }
      if (!done) i++;
    }
    // Merge repeated consonants across rule boundaries ("ck" + "k").
    out = out.filter(function (p, j) { return j === 0 || S.isVowel(p) || p !== out[j - 1]; });
    // Stress: first vowel, or the second after a common unstressed prefix. Others unstressed.
    var vi = [];
    out.forEach(function (p, j) { if (S.isVowel(p)) vi.push(j); });
    if (!vi.length) {
      // No vowel letters at all ("psst", "zzz", "brr"): keep the consonants; plan() picks a nucleus.
      return out.join(' ');
    }
    var main = vi.length > 1 && UNSTRESSED_PREFIX.test(word) ? vi[1] : vi[0];
    vi.forEach(function (j) {
      if (j === main) { out[j] += '1'; return; }
      // Unstressed short vowels reduce to schwa (keep final OW, and IY/IH/UW/ER/diphthongs).
      if (/^(AE|AA|EH|AO|UH)$/.test(out[j]) && !(out[j] === 'OW' && j === out.length - 1)) out[j] = 'AH';
      out[j] += '0';
    });
    return out.join(' ');
  };
})();
