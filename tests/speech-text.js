// Speech: lyrics parsing, dictionary lookups, letter-to-sound fallback, phoneme table shape.
// Pure functions, run in Node in a sandbox with a fake window (no browser needed).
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

function eq(a, b, msg) {
  const ja = JSON.stringify(a), jb = JSON.stringify(b);
  if (ja !== jb) throw new Error(msg + ': got ' + ja + ' expected ' + jb);
}
function ok(c, msg) { if (!c) throw new Error(msg); }

module.exports = async function () {
  const WP = loadSpeech();
  const S = WP.speech;
  const L = t => S.lyrics(t);
  const texts = t => L(t).map(w => w.text);

  // --- lyrics
  eq(L('Hello, world!'), [{ text: 'hello', display: 'Hello,', brk: false }, { text: 'world', display: 'world!', brk: false }], 'punctuation');
  eq(texts("Don't stop, I'm here"), ["don't", 'stop', "i'm", 'here'], 'contractions');
  eq(texts('Don\u2019t'), ["don't"], 'curly apostrophe');
  eq(L('a b\nc / d').map(w => w.brk), [false, true, true, false], 'line break and slash');
  eq(L('end /').map(w => w.brk), [true], 'trailing slash');
  eq(texts('2 10'), ['two', 'ten'], 'numbers');
  eq(L('2').map(w => w.display), ['2'], 'number display');
  eq(texts('21 100 1999 2nd 3.5'), ['twenty', 'one', 'one', 'hundred', 'nineteen', 'ninety', 'nine', 'second', 'three', 'point', 'five'], 'more numbers');
  eq(texts('rock & roll ... (yeah) "quoted"'), ['rock', 'and', 'roll', 'yeah', 'quoted'], 'symbols and quotes');
  eq(L('wait ... what').map(w => w.display), ['wait...', 'what'], 'lone punctuation joins previous');
  eq(texts('well-known'), ['well', 'known'], 'hyphen splits');
  eq(L('  \n\n  '), [], 'empty');
  eq(texts("singin' 'cause"), ["singin'", "'cause"], 'edge apostrophes');

  // --- lyric bug classes (review 1): accents, decades, times, labels, repeat marks
  eq(texts('caf\u00e9 na\u00efve \u00fcber Beyonc\u00e9 jalape\u00f1o'), ['cafe', 'naive', 'uber', 'beyonce', 'jalapeno'], 'accents folded, not deleted');
  eq(L('caf\u00e9!').map(w => w.display), ['caf\u00e9!'], 'accent kept in display');
  eq(S.phonemes('caf\u00e9'), 'K AH0 F EY1', 'cafe pronounced');
  eq(texts("80s '90s 50's"), ['eighties', 'nineties', 'fifties'], 'decades are one step');
  eq(texts('1960s'), ['nineteen', 'sixties'], 'four-digit decade');
  eq(L("'90s").map(w => w.display), ["'90s"], 'decade display');
  eq(texts('10:30 3:00 7:05'), ['ten', 'thirty', 'three', "o'clock", 'seven', 'oh', 'five'], 'times');
  eq(S.phonemes("o'clock"), 'AH0 K L AA1 K', "o'clock");
  eq(texts('[Verse 1]\nHello darkness (x2)\n\n[Chorus: Steve]\nOh x3'), ['hello', 'darkness', 'oh'], 'labels and repeat marks not sung');
  eq(L('[Verse 1]\nhello world (2x)\n[Chorus]\noh').map(w => w.brk), [false, true, false], 'labels keep phrase breaks');
  eq(texts('(ooh) yeah'), ['ooh', 'yeah'], 'parenthesised backing words are still sung');
  eq(S.phonemes('b4'), 'B IY1 F AO1 R', 'digits inside a word (no recursion)');
  eq(S.phonemes('2nite').split(' ')[0], 'T', '2nite');

  // --- heteronyms: sung-lyric reading wins over CMU's first entry
  const het = { tears: 'T IH1 R Z', tear: 'T IH1 R', live: 'L IH1 V', wind: 'W IH1 N D', wound: 'W UW1 N D',
    read: 'R IY1 D', lead: 'L IY1 D', lives: 'L AY1 V Z', close: 'K L OW1 S' };
  for (const w in het) eq(S.phonemes(w), het[w], 'heteronym ' + w);

  // --- vocables and stretched spellings
  const voc = { oh: 'OW1', ohh: 'OW1', ohhh: 'OW1', ooh: 'UW1', oooh: 'UW1', ooo: 'UW1', ah: 'AA1', ahh: 'AA1',
    aah: 'AA1', whoa: 'W OW1', woah: 'W OW1', whoaaa: 'W OW1', yeah: 'Y AE1', yeahhh: 'Y AE1', la: 'L AA1',
    na: 'N AA1', hey: 'HH EY1', heyyy: 'HH EY1', mmm: 'M', mmmm: 'M', woo: 'W UW1', woooo: 'W UW1',
    sooo: 'S OW1', babyyy: 'B EY1 B IY0' };
  for (const w in voc) eq(S.phonemes(w), voc[w], 'vocable ' + w);
  eq(texts("rock 'n' roll"), ['rock', "'n'", 'roll'], "'n' kept");
  eq(S.phonemes("'n'"), 'AH0 N', "'n'");
  eq(S.phonemes("'em"), 'AH0 M', "'em");
  eq(S.phonemes("o'er"), 'OW1 R', "o'er");
  eq(S.phonemes("ol'"), 'OW1 L', "ol'");
  eq(S.phonemes('whatcha'), 'W AH1 CH AH0', 'whatcha');
  eq(S.letterToSound('badger'), 'B AE1 JH ER0', 'dge fallback keeps the following vowel');
  eq(S.letterToSound('smudge'), 'S M AH1 JH', 'final dge');

  // --- override validation
  eq(S.checkPhonemes('HH AH0 L OW1'), { ok: true, bad: [] }, 'valid override');
  eq(S.checkPhonemes('b aa1 Q9 d ax'), { ok: false, bad: ['Q9', 'ax'] }, 'bad override symbols reported');

  // --- dictionary
  ok(WP.dict && WP.dict.count > 30000, 'dict has entries: ' + (WP.dict && WP.dict.count));
  eq(S.phonemes('hello'), 'HH AH0 L OW1', 'hello');
  eq(S.phonemes('every'), 'EH1 V ER0 IY0', 'every');
  eq(S.phonemes('along'), 'AH0 L AO1 NG', 'along');
  eq(S.phonemes("don't"), 'D OW1 N T', "don't");
  eq(S.phonemes("I'm"), 'AY1 M', "I'm");
  eq(S.phonemes("that's"), 'DH AE1 T S', "that's");
  eq(S.phonemes('Voice'), 'V OY1 S', 'case-insensitive');
  eq(S.phonemes("singin'"), 'S IH1 NG IH0 N', "dropped g");
  ok(/T S$|D Z$|S$|Z$/.test(S.phonemes("windpipe's")), 'possessive');
  eq(S.phonemes('10'), 'T EH1 N', 'number word');

  // --- fallback: made-up words give plausible phonemes (valid symbols, one stressed vowel, right shape)
  const valid = p => p.split(' ').every(t => /^[A-Z]+[012]?$/.test(t) && S.PHONEMES[t.replace(/\d/, '')]);
  const cases = { blorft: /^B L AO1 R F T$/, zingle: /^Z IH1 NG AH0 L$/, skronk: /^S K R AA1 NG K$/,
    bryte: /^B R AY1 T$/, flumped: /^F L AH1 M P T$/, shimmerly: /^SH IH1 M ER0 L IY0$/, quazzle: /^K W/,
    grobnak: /^G R AA1 B N AH0 K$/, moonlight: /^M UW1 N L AY2 T$/ };
  for (const w in cases) {
    const p = S.phonemes(w);
    ok(valid(p), w + ' invalid symbols: ' + p);
    ok(cases[w].test(p), w + ' -> ' + p);
  }
  for (const w of ['xylophonical', 'thrimbleworth', 'kwazzy', 'aeiou', 'pfft', 'zzz']) {
    const p = S.phonemes(w);
    ok(p && valid(p), w + ' gave ' + p);
  }

  // --- phoneme table: all 39 ARPAbet phonemes with full shape
  const ALL = 'AA AE AH AO AW AY B CH D DH EH ER EY F G HH IH IY JH K L M N NG OW OY P R S SH T TH UH UW V W Y Z ZH'.split(' ');
  eq(Object.keys(S.PHONEMES).sort(), ALL.slice().sort(), 'phoneme set');
  const KEYS = Object.keys(S.NEUTRAL);
  eq(KEYS.sort(), ['asp', 'backClose', 'fric', 'lipOpen', 'lipRound', 'tipClose', 'tipPlace', 'tongueX', 'tongueY', 'velum', 'voice'], 'neutral keys');
  for (const p of ALL) {
    const e = S.PHONEMES[p];
    ok(['vowel', 'diph', 'stop', 'fric', 'affric', 'nasal', 'approx', 'h'].includes(e.type), p + ' type');
    ok(e.dur > 20 && e.dur < 300, p + ' dur');
    ok(typeof e.burst === 'boolean', p + ' burst');
    for (const c of [e.ctrl, e.ctrl2]) {
      if (!c) continue;
      for (const k in c) {
        ok(KEYS.includes(k), p + ' unknown ctrl key ' + k);
        ok(c[k] >= 0 && c[k] <= 1, p + ' ' + k + ' out of range');
      }
    }
    ok(!!e.ctrl2 === (e.type === 'diph' || e.type === 'affric'), p + ' ctrl2 only for diphthongs/affricates');
    if (/^(P|T|K|CH|F|TH|S|SH|HH)$/.test(p)) ok(e.ctrl.voice === 0, p + ' voiceless');
    if (e.type === 'nasal') ok(e.ctrl.velum === 1, p + ' velum');
    if (e.type === 'stop') ok(e.burst, p + ' burst');
  }
};
