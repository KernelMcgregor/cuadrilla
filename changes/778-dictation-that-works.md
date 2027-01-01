### Added

- Dictation works with nothing to set up: click the microphone, and it uses the Mac's own speech
  recognition, with no key, no download and no audio leaving the Mac. It shows when it is connecting
  and listening, with a live waveform of your voice, and Esc stops it
  ([apps/desktop](apps/desktop/README.md#dictation)).
- The microphone is in the Team tab's message box and in comments on a diff, a pull request, a draft
  review and an element of the preview too.

### Changed

- Dictated words go where the cursor is, not always at the end, and the box can be edited as soon as
  dictation stops.
- Dictation is set up in **Settings › Dictation**, where Deepgram and whisper.cpp stay as choices. The
  microphone button no longer opens a setup panel. An engine you had chosen is kept.
