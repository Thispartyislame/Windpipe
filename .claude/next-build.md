# Next /build: first playable version

Status: **done** (branch build/first-playable; see Build history in CLAUDE.md).

## What the user asked for (their words, lightly tidied)

"I want to recreate this as close as possible" — a video of a vocal-tract plugin (glowing wireframe head,
tongue and throat moving, scope and knobs) singing lyrics live from a controller. "It can break down each
word into a key press and you set the value of the pitch ahead of time. Instead of a keyboard you can hit Z
to go to the next word and X to add vibrato."

## Goal of this build

Type a lyric, set a note per word, press Z through it and hear it **sing the words intelligibly**, with X
for vibrato, while the head view shows the tract moving. Sound quality first: a clear, warm voice on a short
song beats lots of features with a buzzy one.

## Scope

1. **Contracts** (orchestrator, first): articulator controls and ranges, phoneme table shape, word plan
   shape, worklet event and meter messages, song JSON, settings keys, `WP.debug` shapes. Write them into
   CLAUDE.md.
2. **dev-perform** (core first, so others can test): `WP` namespace, `WP.rand`, settings, key input,
   `WP.debug` + `?test=1`; then the song model, the Z/X/Backspace/Home/Esc performer, preview playback,
   autosave + export/import.
3. **dev-voice:** glottis + waveguide tract + nasal branch + turbulence + bursts + limiter as pure
   `WP.dsp` functions; worklet via Blob URL; engine with meters; offline renderer used by `WP.debug.render`.
4. **dev-speech:** packed CMU dictionary (`tools/build-dict.js` -> `js/gen/dict.js`), letter-to-sound
   fallback, phoneme table tuned by measured formants, word plans (onset/nucleus/coda, stress), the
   intelligibility tool.
5. **dev-ui:** head cross-section from live tract data, scope, spectrum with formant markers, pitch readout,
   knobs (Tenseness, Breath, Tract size, Vibrato rate, Vibrato depth, Glide, Volume, Room), piano strip,
   lyric box + word chips with note entry, "click to start audio", help overlay.

Starter song to ship as the default (original words, so no lyrics are copied):
"oh my voice is made of air / every word I hold is here / press the key and sing along / that's the way I
sing this song", with a simple melody in A minor set as each word's note.

## Done means

- `node tests/run-all.js` passes: boots with no page errors; pitch within ±10 cents of each word's note
  after its glide; F1/F2 for /a/ /i/ /u/ in the right regions; fricatives and plosives measurably present;
  no NaN and no clicks on start, retrigger and stop; vibrato depth matches the knob; Z/X scripted timings
  land where expected; song JSON round-trips; same seed and script render identical samples.
- WAVs of the starter song (preview and a scripted Z/X performance) and of a word list are exported to a
  temp folder for Steve to listen to, and the orchestrator says where.
- Screenshots while singing /a/, /i/, /u/ and /s/ show the head view visibly changing shape; the whole
  layout looks like a clean dark studio plugin at 1280x720 and 1920x1080.
- CLAUDE.md updated (contracts, what was built, how to tune vowels, known weak sounds).
