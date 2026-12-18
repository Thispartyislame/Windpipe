# Windpipe — handoff notes

A singing vocal-tract synthesizer that runs in the browser. Inspired by a video of someone performing
sung lyrics live through a vocal-tract plugin (a glowing wireframe head with the tongue and throat moving,
a scope, knobs, a hardware controller). Our version swaps the keyboard/controller for two keys:

- You type the lyrics. Each **word becomes one step**.
- You set each word's **pitch ahead of time** (a note like `A3`, chosen per word).
- Performing: **Z** sings the next word, **X** adds vibrato.

Personal project for Steve (the owner), never sold: free, no accounts, no ads, nothing online. Steve works
for a guitar pedal company and builds a lot of audio tools, so the sound matters more than anything else.

## The experience
1. **Write**: type or paste lyrics into the lyric box. They split into word chips in order (punctuation
   kept for display, ignored for sound; a line break or `/` is a phrase break).
2. **Tune**: each chip shows its word, its phonemes (editable) and its note. Set notes by typing (`C4`,
   `F#3`, `Bb2`), clicking a small piano strip, or arrow keys on the selected chip (up/down = semitone,
   shift = octave). "Fill" sets every following word to the same note. Optional per word: glide-in time,
   length hint, vibrato on/off by default, accent (louder onset).
3. **Perform**: press **Z** and the next word starts: its onset consonants, then the vowel at the word's
   pitch. **Holding Z sustains the vowel**; **releasing Z finishes the word** (coda consonants, then the
   tract relaxes). Pressing Z again moves to the next word. If Z is pressed while a word is still sounding,
   that word ends quickly and the next one starts, gliding from the old pitch to the new one.
   **Hold X** for vibrato: it eases in over ~150 ms and eases out on release (rate and depth on knobs).
   Other keys: **Backspace** = step back one word (no sound), **Home** = back to the first word,
   **Esc** = stop/silence. All rebindable. The current word is highlighted; the next one is shown large so
   you can read ahead while performing.
4. **Preview**: a Play button sings the whole song by itself (each word for its length hint at a set tempo)
   so you can check notes before performing.

Songs save to the browser automatically and export/import as `.json` files.

## The look
Dark studio-plugin look, original design (do not copy any existing plugin's UI):
- Centre-left: **wireframe head cross-section** in thin cyan lines on near-black. The vocal tract inside
  glows warm amber where the air is, and the tongue, lips, velum and constriction move in real time with
  the sound (drawn from the actual tract diameters, not a canned animation).
- Right: **oscilloscope** of the output, a small **spectrum with formant markers**, and a pitch readout
  (note name + cents).
- Bottom: row of **round knobs** with coloured value arcs (Tenseness, Breath, Tract size, Vibrato rate,
  Vibrato depth, Glide, Volume, Room), and a **piano strip** that lights the current note.
- Top or lower panel: the lyric/word chips editor.
- Canvas 2D is fine for all of it (WebGL not needed). 60 fps, crisp on high-DPI screens.

## Stack and hard rules
- Plain classic scripts, global namespace `WP`, **no modules, no bundler, no framework, no CDN**.
  `index.html` must run by double-clicking it (`file://`).
- Audio is **Web Audio with an AudioWorklet**. Chrome will not `addModule()` a worklet from a `file://`
  path, and a Blob URL fails too on a `file://` page (origin `null`), so the worklet source is built as a
  string and loaded from a **`data:text/javascript` URL** (tested: works from file:// in Chromium). The DSP lives in plain
  functions (`WP.dsp.*`) written once and used both inside the worklet and in the offline renderer for
  tests, so what the tests measure is exactly what you hear.
- Never `fetch()` anything at runtime. Data files (the pronunciation dictionary) are generated into
  `js/gen/*.js` by tools in `tools/` and committed, so the app works without running anything.
- Deterministic: the synth takes all randomness (breath noise, jitter) from a seeded RNG (`WP.rand`);
  given the same song, settings and key timings it renders the same samples. Tests rely on this.
- Original code. Pink Trombone (Neil Thapen) is the classic reference for this kind of synth; studying
  its approach is fine, but if any of its code is ported, check its licence first and credit it in README.
- Low latency matters: Z to sound in under ~20 ms of DSP-side delay (render quantum 128 samples, no big
  buffers, events sent to the worklet with sample-accurate timestamps).

## How the voice works (target design; dev-voice owns the details)
- **Glottis**: LF-style glottal pulse with pitch, tenseness (breathy to pressed), aspiration noise, small
  natural jitter/shimmer, smooth pitch glides, vibrato as a sine plus slight randomness.
- **Tract**: ~44-segment waveguide (Kelly-Lochbaum) from glottis to lips, with a **nasal branch** at the
  velum, reflection at the lips, losses, and **turbulence noise** injected at constrictions (fricatives:
  s, sh, f, th, h) and **bursts** for plosives (p, t, k, b, d, g).
- **Articulators**: the tract shape comes from a small set of controls: tongue position and height,
  lip opening/rounding, tip/blade constrictions (place and amount), velum open, voicing on/off, plus
  tract size. Phonemes are targets for these controls; the synth moves between targets smoothly with
  per-articulator speeds so speech is not robotic.
- Sample rate: run at the context rate (44.1/48 kHz); the waveguide may oversample internally.
- Output: soft limiter, optional small room reverb, no clipping, no clicks on start/stop/retrigger.

## Words to sound (dev-speech owns)
- Lyrics -> words -> **phonemes** (ARPAbet) using the **CMU Pronouncing Dictionary** packed into
  `js/gen/dict.js` by `tools/build-dict.js` (keep its licence notice; pack the common words to keep the
  file reasonable, e.g. the 30–50k most frequent, plus a letter-to-sound fallback for anything missing).
  Users can override any word's phonemes in its chip.
- A word plays in three parts: **onset** (consonants before the first vowel), **nucleus** (the vowel,
  sustained while Z is held; diphthongs move through their second target over the hold), **coda**
  (consonants after the vowel, played on release). Multi-syllable words: syllables before the last
  stressed vowel play through quickly at the word's pitch, then the main vowel is the one held (later:
  per-syllable notes, see roadmap).
- Each phoneme maps to articulator targets, voicing, noise amount and a typical duration.

## Architecture (planned; builders keep this up to date)
```
index.html            layout + script tags in load order
css/app.css
js/core.js            WP namespace, seeded RNG, settings, key input + rebinding, WP.debug hooks, ?test=1
js/voice/             dsp.js (glottis, tract, nose, noise, limiter; pure functions), worklet.js (builds the
                      worklet source string -> data: URL), engine.js (AudioContext, sends events, meters),
                      offline.js (renders a song + key script to samples for tests and Export WAV)
js/speech/            text -> words -> phonemes (dict + fallback), phoneme table -> articulator targets,
                      syllable split, word plan (onset/nucleus/coda with timings)
js/perform/           song model (words, notes, options), performer (Z/X/Backspace/Home/Esc -> voice
                      events), preview player, save/load/export/import
js/ui/                head cross-section, scope, spectrum, knobs, piano strip, lyric/word chips editor
js/gen/dict.js        GENERATED by tools/build-dict.js; never edit by hand
tools/                build-dict.js, phoneme/formant check tools
tests/                Playwright tests (see tests/README.md)
```
Test hooks (`WP.debug`): `seed(n)`, `key(name, down)` (simulate Z/X/etc. at the current time),
`render(song, script)` (offline: `script` is a list of `{t, key, down}`; returns `{samples, rate, f0[],
rms[], formants[]}`), `state()` (song position, current word/phoneme, pitch, articulators as JSON) and
`shot()` (screenshot data URL). `?test=1` starts with audio unstarted and a fixed seed.

## Working with agents
Specialist builders in `.claude/agents` own areas and edit only their own files:
- **dev-voice**: `js/voice/` (DSP, worklet, audio engine, offline renderer, WAV export)
- **dev-speech**: `js/speech/`, `js/gen/`, `tools/` (dictionary, phonemes, articulator targets, word plans)
- **dev-perform**: `js/core.js`, `js/perform/` (song model, Z/X performance, preview, saving, debug hooks)
- **dev-ui**: `js/ui/`, `index.html`, `css/` (head view, scope, knobs, piano, word editor, layout)

`/build <request>` makes the main session the orchestrator: plan by area, brief the builders
(parallel when independent, never two on one file), integrate, run the tests, listen through
measurements and look at screenshots, run the matching reviewers for bigger changes, commit. Reviewers
(`review-*`) only report; `/review` runs them all. Shared contracts are written below under "Contracts" as
they are agreed; change a contract only through the orchestrator.

## Contracts
Agreed before the first build. Change only through the orchestrator.

### Files and load order (index.html, owned by dev-ui)
`js/core.js`, `js/gen/dict.js`, `js/speech/text.js`, `js/speech/phonemes.js`, `js/speech/plan.js`,
`js/voice/dsp.js`, `js/voice/analyze.js`, `js/voice/worklet.js`, `js/voice/engine.js`, `js/voice/offline.js`,
`js/perform/song.js`, `js/perform/performer.js`, `js/perform/preview.js`, `js/perform/storage.js`,
`js/perform/debug.js`, then `js/ui/*.js` with `js/ui/main.js` last (it boots the app). A builder may add more
files inside its own folder; tell the orchestrator so index.html gets them.

### Core (dev-perform, `js/core.js`)
`WP` global. `WP.rand()` -> [0,1), `WP.seed(n)`; `WP.makeRng(seed)` -> independent rng function (the DSP uses
its own). Event bus `WP.on(name, fn)`, `WP.off`, `WP.emit(name, data)`. Events: `song` (song changed),
`word` ({index, word} current word changed), `settings` (settings object), `perform` ({type:'start'|'end'|
'stop'|'vib', index}), `meter` (meter object from the voice). `WP.settings` object (below), `WP.setSetting(k,v)`
emits `settings`. `WP.test` true when `?test=1`. Notes: `WP.noteToHz('A4')` = 440, `WP.noteToMidi`,
`WP.midiToNote` (sharps, e.g. `C#4`), accepts `Bb2`, `F#3`. Singable range `WP.NOTE_MIN`..`WP.NOTE_MAX` = 24..84
(C1..C6); `WP.noteInRange(v)`; `WP.normNote` returns null outside it. `word` event is `{index, word, next,
nextWord}` (index = sounding/last sung word, next = what Z sings). Also `preview` `{playing}`, `capture`
`{action}|null`, `audio` `{state}`; `perform` events may carry `legato`, `on`, `auto`.

### Settings keys (defaults)
`tenseness` 0..1 (0.6), `breath` 0..1 (0.15), `tractSize` 0.8..1.2 (1.0), `vibRate` Hz 3..8 (5.5),
`vibDepth` cents 0..100 (35), `glide` ms 0..300 (60), `volume` 0..1 (0.8), `room` 0..1 (0.15),
`tempo` bpm 40..240 (90), `loop` bool (false), `keys` {next:'KeyZ', vib:'KeyX', back:'Backspace',
home:'Home', stop:'Escape'} (KeyboardEvent.code values).

### Articulator control frame (`ctrl`), all numbers 0..1
`tongueX` tongue body position (0 back/pharynx .. 1 front/palate), `tongueY` tongue body openness
(0 high/close .. 1 low/open), `lipOpen` (0 closed .. 1 wide), `lipRound` (0 spread .. 1 rounded/protruded),
`tipPlace` (0 dental .. 0.5 alveolar .. 1 postalveolar), `tipClose` (0 tip down .. 1 full closure),
`backClose` (0 .. 1 velar closure), `velum` (0 shut .. 1 open/nasal), `voice` (voicing amount),
`fric` (turbulence strength at the tightest constriction), `asp` (aspiration at the glottis, for h).
Neutral schwa: tongueX .5, tongueY .5, lipOpen .6, lipRound .2, tipPlace .5, tipClose 0, backClose 0,
velum 0, voice 1, fric 0, asp 0. `WP.speech.NEUTRAL` holds it.

### Phoneme table (dev-speech, `WP.speech.PHONEMES`)
`PHONEMES['AA'] = {type:'vowel'|'diph'|'stop'|'fric'|'affric'|'nasal'|'approx'|'h', ctrl:{partial ctrl},
ctrl2:{partial, diphthong end / affricate release}, dur: ms, burst: bool}`. ARPAbet without stress digits.

### Word plan (dev-speech, `WP.speech.plan(text, phOverride)`)
`WP.speech.lyrics(text)` -> `[{text, display, brk}]` (brk = phrase break after this word).
`WP.speech.phonemes(word)` -> `'HH AH0 L OW1'` (dict or fallback). `WP.speech.plan(text, ph?)` ->
`{text, ph, onset:[seg], nucleus:{seg, seg2|null}, coda:[seg]}` with `seg = {ph, ctrl: full ctrl frame,
dur: ms, burst: bool, stress?}`. Earlier syllables of a multi-syllable word are included at the front of `onset`.
Also `WP.speech.NEUTRAL`, `REST` (neutral, unvoiced: after a coda), `CTRL_KEYS`, `frame(partial, base)`,
`fold(str)` (strips accents), `LYRIC_PRON` (lyric-preferred pronunciations checked before the dictionary:
tears, live, wind, read, lead...), `checkPhonemes(str)` -> `{ok, bad[]}`. Overrides without stress digits:
stress copied from the dictionary pronunciation when the vowel count matches, else the first vowel is held.
Vowels are retuned with `node tools/tune-vowels.js --write`; words checked with `tools/check-words.js`.

### Voice (dev-voice)
DSP: `WP.dspFactory` is ONE self-contained function (no outside references) that returns
`{create(rate, seed), event(state, ev), process(state, out, n)}`; `out` is a Float32Array filled with n mono
samples. `WP.dsp = WP.dspFactory()`. The worklet source is `'(' + WP.dspFactory + ')()'` plus a processor
class, loaded as a data: URL. Events (same objects live and offline; `t` = absolute sample frame, the DSP
applies each at its exact frame):
- `{t, type:'seq', segs:[{ctrl, dur}]}` move through control targets in order (each reached over a smoothing
  time and held for `dur` ms); the last seg holds until the next seq.
- `{t, type:'pitch', hz, glide}` glide (ms) to a new pitch.
- `{t, type:'gain', value, ms}` loudness target 0..1 over ms (0 = silent; voicing/noise all scale with it).
- `{t, type:'accent', amount}` short loudness boost at the onset.
- `{t, type:'vib', on}` vibrato on/off (eased ~150 ms); rate/depth from settings.
- `{t, type:'set', key, value}` any setting from the list above that affects sound.
- `{t, type:'stop'}` fast fade (~15 ms) to silence, articulators to neutral.
- `{t, type:'cancel', from}` (acts when received, not at `t`) drop every queued (not yet applied) event whose
  frame is >= `from`; events sent after it are kept. The performer uses `from = F+1`. Lets the
  performer send future events (fades, delayed vibrato) to the worklet straight away and take them back
  when the player does something new, instead of holding them on the main thread.
Engine `WP.voice`: `start()` -> Promise (call from a user gesture), `started`, `now()` -> current frame,
`rate`, `send(ev)` (fills `t` with now + small lookahead if missing), `onMeter(fn)`. Meters ~60/s:
`{diam: Float32Array(44) tract diameters glottis->lips, nose: Float32Array, velum, f0, rms, scope:
Float32Array(1024) recent output, ctrl}`; also emitted as `WP.emit('meter', m)`.
Engine start tries, in order: AudioWorklet from a `data:` URL, then from a Blob URL, then a
**ScriptProcessorNode fallback** that runs the same `WP.dsp` on the main thread (for viewers whose CSP blocks
worklet modules, e.g. the Claude app's file preview). `WP.voice.mode` = 'worklet-data'|'worklet-blob'|'script'.
Same events, meters and `now()` in every mode. Also `WP.voice.out` (unity gain tap), `startErrors`, `resume()`,
`start({modes, bufferSize, seed})`; script mode uses 1024-frame buffers (grows to 2048 if late) after a short
DSP warm-up. On iOS `start()` resumes synchronously inside the gesture and sets `navigator.audioSession.type`
= 'playback'. Below 900 px wide the UI switches to a stacked phone layout with the touch bar at the bottom.
The engine emits `WP.emit('audio', {state})` (`'running'|'suspended'|'interrupted'|'closed'|'failed'`) whenever
the AudioContext state changes, and tries `resume()` on the next user gesture; the UI shows it.
`WP.voice.state` = last audio state ('idle' before start). The engine hands meter buffers back to the worklet
(`{type:'recycle'}`) two meters later, so only the newest two meters are guaranteed intact.
Offline `WP.voice.renderOffline(events, seconds, {rate=44100, seed=1, settings})` -> `{samples, rate, meters}`
using the same `WP.dsp`, queuing events in list (send) order. Analysis `WP.analyze`: `f0(samples, rate)`, `rms`, `formants` per 10 ms frame, `toWav(samples,
rate)` -> Uint8Array.

### Performer (dev-perform, `WP.perform`)
`setSong(song, {applySettings, silent})`, `song`, `index` (next word to sing), `setIndex(i)` (start here; stops
a running preview), `keyDown(code, frame?)`, `keyUp(code, frame?)`, `state()`. Future events (fades, auto
vibrato) are sent at once with their real frames and superseded with `cancel`. Diphthongs move to their second
target on Z release (sung style). Any performance key stops a running preview first (`WP.preview.driving()`
marks the preview's own keys). `WP.song.changed()` after editing a song in place.
It turns keys into voice events through a sink (`WP.voice.send` live, an array offline). `WP.preview.play()/
stop()`. Storage `WP.storage.save/load/exportJson/importJson`.

### Sample songs (dev-perform `js/perform/samples.js`; menu by dev-ui)
`WP.song.SAMPLES` = `[{id, title, credit, make()}]` where `make()` returns a fresh, validated song object.
`WP.song.sample(id)` -> fresh song or null. Samples: `starter`, `daisy-bell` (51 syllable steps, A major,
3/4), `daisy-2001` (same, plain deep voice, slows and sinks from line 4: the 2001 shutdown style). Each sample
carries a full voice-settings preset so loading one resets the previous sample's voice. Hyphenated syllables
("Dai-sy") are separate steps; `lyricsOf` joins them back without a space. The starter song is also listed (id `starter`). Loading a sample
replaces the current song (the UI asks first if the current song has unsaved edits since load, or simply
relies on autosave + Export; dev-ui decides) and applies the sample's settings.

### Song JSON
`{version:1, title, tempo, settings:{...overrides}, words:[{text, ph:null|'HH AH0 L OW1', note:'A3',
glide:null|ms, len:1 (beats, preview), vib:false, accent:false, brk:false}]}`.

### Debug (dev-perform, `js/perform/debug.js`)
`WP.debug.seed(n)`, `key(code, down)`, `render(song, script)` where script = `[{t: seconds, key: code,
down: bool}]` -> `{samples, rate, f0[], rms[], formants[], frameMs:10, events}`, `events(song, script)` (event
list only, with a `cancels` count), `state()`, `shot()` (async,
data URL of the whole UI, made by dev-ui as `WP.ui.shot()`).

### Tests
Each builder writes its own test files: `tests/voice-*.js`, `tests/speech-*.js`, `tests/perform-*.js`,
`tests/ui-*.js`. `tests/lib.js` and `run-all.js` belong to the orchestrator. Set `CHROME_PATH` to use a
preinstalled Chromium if Playwright's own download is unavailable.

## Testing
`npm install` once, then `node tests/run-all.js`. All must pass before committing. Sound is checked by
numbers from offline renders: pitch within ±10 cents of the word's note after the glide, vowel formants
F1/F2 in the right regions for /a/ /i/ /u/, no NaN, no clicks (sample-to-sample jumps) on start, retrigger
and stop, vibrato adds the set depth, Z/X timings land where scripted. Every visible feature gets a
screenshot check. Also export a few WAVs to a temp folder so a person can listen.

## UI notes (dev-ui)
Script order inside `js/ui/`: util, head, scope, knobs, piano, editor, touch, shot, main. `?demo=1` animates the head
without audio; `WP.ui.setMeter(m)` injects a meter for tests; `WP.ui.stats` frame cost; `WP.ui.head.DIAM_SCALE`
10 mm per diameter unit. Double-click a chip / Shift+Enter / popover "Start here" = start from that word.
Layout fits down to 1280x560. Touch: on touch screens (or `?touch=1`) big on-screen **SING** (hold = Z) and
**VIB** (hold = X) buttons, plus back/home, drive `WP.perform` like the keys. Songs menu (top bar): `ui.loadSample(id)`; asks before replacing only when the
current song is not an unedited sample.

## Build history
- **First playable (build/first-playable).** Voice: LF glottis, 44-segment waveguide + nose, place-dependent
  frication, bursts, loudness normaliser (vowels within ~1 dB across A2..A5), lookahead limiter, reverb,
  data: URL worklet, audio-state handling, idle path. Speech: CMU dict (41k words, 650 KB), lyric-preferred
  pronunciations, accents/decades/times/vocables, tuned vowels, onset/nucleus/coda plans with
  coarticulation. Performer: Z/X/Backspace/Home/Esc, legato, coda protection on re-taps, cancelable future
  events, preview, autosave/import/export. UI: head view from the real tract, scope, spectrum, tuner, knobs,
  piano, chip editor. One review round fixed: s/z hiss lost next to round vowels, heteronyms, stale reverb
  tail, hot gain staging, 16 dB vowel level jumps, harsh /s/, late fades, preview/key mixing, Enter focus
  trap, laptop layout. Known weak: /l/ /r/ rough, AO F2 high, UW hand-set, fallback rules ~17% phoneme error,
  formant estimator unreliable at A4+.
- **Samples + phone (main).** Daisy Bell and the 2001-style winding-down Daisy, Songs menu; audio fallback chain
  (data: -> blob: -> ScriptProcessor) so it sings inside strict viewers like the Claude app preview; touch
  SING/VIB/Back/Home and a phone layout. Not yet verified on a real iPhone. Possible: worklet warm-up for the
  first note.

## Roadmap
- Possible: per-word `set` (e.g. tenseness drifting down) and an in-note pitch sag, for a smoother 2001-style
  wind-down (needs a Song JSON + voice contract change).
1. NEXT: listen tests with Steve and tune by ear (consonant clarity, /l/ /r/, voice presets).
2. Per-syllable notes (melisma: hold one syllable across several notes with a third key), timing record and
   playback of a performance, Export WAV of a performance.
3. Web MIDI input (play notes from a controller, knobs mapped to the on-screen knobs), more voices/presets
   (child, deep, robot, whisper), harmony (a second voice a set interval away).
