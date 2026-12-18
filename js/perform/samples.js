// Sample songs: WP.song.SAMPLES = [{id, title, credit, make()}], WP.song.sample(id) -> fresh song or null.
// Each sample is a complete preset: its settings carry every voice setting (except volume, which is the
// listener's), so loading samples one after another always sounds the same.
(function (root) {
  'use strict';
  var WP = root.WP;

  // Voice settings a sample sets (volume, loop and keys stay the player's own).
  var PRESET_KEYS = ['tenseness', 'breath', 'tractSize', 'vibRate', 'vibDepth', 'glide', 'room'];
  function preset(over) {
    var s = {};
    PRESET_KEYS.forEach(function (k) { s[k] = WP.SETTINGS_SPEC[k].def; });
    for (var k in over || {}) s[k] = over[k];
    return s;
  }

  function finish(obj) {
    var r = WP.song.validate(obj);
    if (!r.ok) throw new Error('sample song invalid: ' + r.error);
    return r.song;
  }

  function transpose(note, semis) {
    return semis ? WP.midiToNote(WP.noteToMidi(note) + semis) : note;
  }

  // ---------------------------------------------------------------- Daisy Bell (Harry Dacre, 1892)
  // Public-domain chorus, one step per syllable (hyphens split words into steps, see WP.speech.lyrics).
  // Melody in A major so it sits in E3..E4. Rows: [display, ph override|null, note, beats, vib]; a row
  // ending a line gets brk from its line. Syllable fragments are not dictionary words, so they carry ph.
  var DAISY_LYRICS = 'Dai-sy, Dai-sy, give me your an-swer, do\n' +
    "I'm half cra-zy, all for the love of you\n" +
    "It won't be a sty-lish mar-riage,\n" +
    "I can't af-ford a car-riage,\n" +
    "But you'll look sweet up-on the seat\n" +
    'of a bi-cy-cle built for two';
  var DAISY = [
    [ // line 1
      ['Dai-', 'D EY1', 'E4', 3], ['sy,', 'Z IY1', 'C#4', 3], ['Dai-', 'D EY1', 'A3', 3], ['sy,', 'Z IY1', 'E3', 3],
      ['give', null, 'F#3', 1], ['me', null, 'G#3', 1], ['your', null, 'A3', 1],
      ['an-', 'AE1 N', 'F#3', 2], ['swer,', 'S ER1', 'A3', 1], ['do', 'D UW1', 'E3', 6, 1]
    ],
    [ // line 2
      ["I'm", 'AY1 M', 'B3', 3], ['half', null, 'E4', 3], ['cra-', 'K R EY1', 'C#4', 3], ['zy,', 'Z IY1', 'A3', 3],
      ['all', null, 'F#3', 1], ['for', 'F AO1 R', 'G#3', 1], ['the', 'DH AH0', 'A3', 1],
      ['love', null, 'B3', 2], ['of', 'AH1 V', 'C#4', 1], ['you', 'Y UW1', 'B3', 6, 1]
    ],
    [ // line 3
      ['It', null, 'C#4', 1], ["won't", 'W OW1 N T', 'D4', 1], ['be', null, 'C#4', 1], ['a', 'AH0', 'B3', 2],
      ['sty-', 'S T AY1', 'E4', 1], ['lish', 'L IH1 SH', 'C#4', 3],
      ['mar-', 'M AE1', 'B3', 2], ['riage,', 'R IH1 JH', 'A3', 4, 1]
    ],
    [ // line 4
      ['I', 'AY1', 'B3', 1], ["can't", 'K AE1 N T', 'C#4', 1], ['af-', 'AH1', 'A3', 1], ['ford', 'F AO1 R D', 'F#3', 2],
      ['a', 'AH0', 'A3', 1], ['car-', 'K AE1', 'F#3', 3], ['riage,', 'R IH1 JH', 'E3', 6, 1]
    ],
    [ // line 5
      ['But', null, 'E3', 1], ["you'll", 'Y UW1 L', 'A3', 1], ['look', null, 'C#4', 1], ['sweet', null, 'B3', 3],
      ['up-', 'AH1 P', 'E3', 1], ['on', 'AA1 N', 'A3', 1], ['the', 'DH AH0', 'C#4', 1], ['seat', null, 'B3', 3]
    ],
    [ // line 6
      ['of', 'AH1 V', 'C#4', 1], ['a', 'AH0', 'D4', 1], ['bi-', 'B AY1', 'E4', 1], ['cy-', 'S IH1', 'C#4', 2],
      ['cle', 'K AH1 L', 'A3', 1], ['built', null, 'B3', 3], ['for', 'F AO1 R', 'E3', 3], ['two', null, 'A3', 6, 1]
    ]
  ];

  // Flat word list; fn(row, lineIndex, stepIndex, total) may adjust each word.
  function daisyWords(fn) {
    var total = 0, i = 0, words = [];
    DAISY.forEach(function (line) { total += line.length; });
    DAISY.forEach(function (line, li) {
      line.forEach(function (r, k) {
        var w = { text: r[0], ph: r[1], note: r[2], glide: null, len: r[3], vib: !!r[4], accent: false,
          brk: k === line.length - 1 && li < DAISY.length - 1 };
        if (fn) fn(w, li, i, total);
        words.push(w); i++;
      });
    });
    return words;
  }

  function daisyBell() {
    return finish({
      version: 1, title: 'Daisy Bell (Bicycle Built for Two)', tempo: 140,
      settings: preset({ glide: 80 }),
      words: daisyWords()
    });
  }

  // "Winding down": the same chorus sung plainly and a little deep, then from line 4 on every step lasts
  // longer (to ~2.5x by the last word) and the melody sinks (line 5 down 2, line 6 down 4..8 semitones),
  // with the last words sliding down into their notes.
  var SINK = { 3: [0, 0, 0, 0, -1, -1, -1], 4: [-2, -2, -2, -2, -2, -2, -3, -3], 5: [-4, -4, -5, -5, -5, -6, -7, -8] };
  var GLIDE_END = { 5: [null, null, null, null, null, 150, 220, 300], 4: [null, null, null, null, null, null, 100, 120] };
  function daisy2001() {
    var startSlow = 28; // first step of line 4
    return finish({
      version: 1, title: 'Daisy Bell (2001: winding down)', tempo: 100,
      settings: preset({ tractSize: 1.08, tenseness: 0.5, breath: 0.08, vibDepth: 0, glide: 40, room: 0.25 }),
      words: daisyWords(function (w, li, i, total) {
        w.vib = false;
        var k = i - DAISY.slice(0, li).reduce(function (s, l) { return s + l.length; }, 0);
        if (SINK[li]) w.note = transpose(w.note, SINK[li][k]);
        if (GLIDE_END[li] && GLIDE_END[li][k] != null) w.glide = GLIDE_END[li][k];
        if (i >= startSlow) {
          var x = (i - startSlow) / (total - 1 - startSlow); // 0..1 across the last three lines
          w.len = +(w.len * (1 + 1.5 * Math.pow(x, 1.4))).toFixed(3);
        }
      })
    });
  }

  function starterSample() {
    var s = WP.song.starter();
    s.settings = preset(s.settings);
    return finish(s);
  }

  var SAMPLES = [
    { id: 'starter', title: 'Made of Air', credit: 'Windpipe starter song', make: starterSample },
    { id: 'daisy-bell', title: 'Daisy Bell (Bicycle Built for Two)', credit: 'Harry Dacre, 1892 - public domain', make: daisyBell },
    { id: 'daisy-2001', title: 'Daisy Bell (2001: winding down)',
      credit: 'Harry Dacre, 1892 - public domain; styled after the shutdown scene in 2001: A Space Odyssey', make: daisy2001 }
  ];

  WP.song.SAMPLES = SAMPLES;
  WP.song.sample = function (id) {
    for (var i = 0; i < SAMPLES.length; i++) if (SAMPLES[i].id === id) return SAMPLES[i].make();
    return null;
  };
  // Lyric text of Daisy Bell as typed (tests check WP.song.fromLyrics gives the same steps).
  WP.song.DAISY_LYRICS = DAISY_LYRICS;
})(typeof window !== 'undefined' ? window : globalThis);
