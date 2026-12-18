---
description: Orchestrate the specialist builder agents (dev-voice, dev-speech, dev-perform, dev-ui) to do a piece of work, then test, measure, look at it, optionally review, and commit
argument-hint: "<what you want built or changed, or 'next-build.md'>"
---

You are the orchestrator. The user wants: $ARGUMENTS
(If that says next-build.md or is empty, the request is `.claude/next-build.md`.)

Coordinate the specialists; do not do their work yourself except small glue fixes.

1. **Plan.** Read CLAUDE.md. Work out what the request needs in each area and who owns it:
   - dev-voice: DSP (glottis, tract, nose, noise, bursts, limiter), worklet + data:-URL loader, audio engine, offline renderer, WAV export
   - dev-speech: dictionary + packer, letter-to-sound, phoneme table and articulator targets, syllables, word plans
   - dev-perform: core (WP namespace, RNG, settings, keys, debug hooks), song model, Z/X performer, preview, save/load/export/import
   - dev-ui: head cross-section, scope, spectrum, pitch readout, knobs, piano strip, word editor, layout, index.html, CSS
   If the request is unclear in a way that changes the work, ask the user before starting. If it is small and sits in one area, one builder is enough.
2. **Contracts first.** When areas must exchange data (articulator controls, phoneme table, word plan, worklet event messages, meters, song JSON, settings, debug hook shapes), write or update the contract in CLAUDE.md under "Contracts" before briefing anyone, so the builders can work in parallel against it.
3. **Order the work.** Things others depend on come first (usually contracts and core/debug hooks, then voice and speech, then performer, then UI polish). Builders whose tasks don't depend on each other run **in parallel in one message**. Two builders never edit the same file at the same time.
4. **Brief each builder** with: the goal in the user's words, exactly what to do in their area, the contracts they provide or rely on, and what "done" means (what to test, which numbers to measure, which WAVs and screenshots to make).
5. **Integrate.** Read each report. Route anything a builder needed from another area to that builder. Fix small glue issues yourself. Run `node tools/build-dict.js` if the dictionary changed.
6. **Test, measure and look.** Run `node tests/run-all.js`; everything must pass. If something fails, send it back to the owning builder with the failure. Check sound through the measurements (pitch, formants, clicks, timing) and export a few WAVs to a temp folder for the user to listen to; look at screenshots yourself for anything a person sees; drive scripted Z/X performances for anything a person does.
7. **Review (bigger changes).** For new features or changes across several areas, run the reviewers for the areas touched (`review-voice`, `review-speech`, `review-perform`, `review-ui`, in parallel, in the background) and have the builders fix real findings; re-run the tests.
8. **Finish.** Update CLAUDE.md (a short paragraph on what changed, new conventions and contracts, the roadmap), commit on the working branch with a clear message, push. Do not merge to main unless the user says so.
9. **Report to the user** in plain words: what was built, how it was checked, what to try (keys, a sample lyric), where the sample WAVs are, and anything not done or uncertain.
