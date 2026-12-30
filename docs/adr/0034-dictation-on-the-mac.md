# ADR 0034: Dictation uses the Mac's own speech recognition

**Status:** accepted, 2026-12-30; amends [ADR 0009](0009-dictation.md)

## Context

The owner clicked the microphone and got a setup panel: a Deepgram key, or whisper.cpp to install and
a model to download (#778). Dictation has to work on the first click. ADR 0009 ruled out the Web Speech
API, which has no engine in Electron, but not the Mac's own Speech framework, which needs native code.
The app ships for the Mac (ADR 0012).

## Options

1. **Bundle whisper.cpp and its model.** The same everywhere, but 150 MB more to download, English
   only, about a second behind, and no word before the piece is transcribed.
2. **A native Node module around the Speech framework.** No extra process, but built against
   Electron's ABI, and a crash in it takes the app down.
3. **A small helper program around the Speech framework**, one process per dictation: PCM in, a line
   of JSON out for each thing heard.

## Decision

Option 3, as the default engine. Deepgram and whisper.cpp stay as choices.

- **On the Mac only.** The helper asks for on-device recognition and refuses to run without it: Apple's
  framework otherwise sends audio to Apple. It takes the user's first language, in their region or
  another. A Mac without that language's model says to turn on Dictation, which fetches it.
- **The page still captures the microphone** and sends PCM, as in ADR 0009. The three engines are
  streams behind one interface, and the waveform is drawn from the same capture.
- **The engine used is the one chosen.** When it can't work, the button says why. It never falls back
  on another: that could send to Deepgram what was meant to stay on the Mac. An engine chosen before
  this change is kept.
- **A dictation starts once its engine hears**, so the button can say *Connecting…* and mean it.
  Giving up before that ends it at once.
- **Nothing is set up at the button.** The engines are in Settings › Dictation. An error is one line
  with one link: to the pane of System Settings, or to Settings › Dictation.
- **The words go at the cursor**, and the box is read-only only while it listens. Last words that come
  later find their place among what was edited since; words changed by hand are left alone.
- **Permissions:** macOS asks for the microphone and for speech recognition in the app's name; the
  bundle's `Info.plist` says why for both.

## Consequences

- Packaging needs the Xcode command line tools, for `swiftc`. CI builds no package, so it doesn't
  compile the helper: a change to it is compiled and tried by hand (apps/desktop/README.md, Dictation).
- Apple ends a recognition by itself after some silence, and starts an utterance's text anew after a
  pause. The helper goes on with a new recognition, and the app joins the utterances.
- On Linux and Windows there is no engine of the system's: the button says so and links to the choices.
