# ADR 0009: Dictation streams to Deepgram from the main process

**Status:** accepted, 2026-12-19; the default engine and where it is set up are amended by
[ADR 0034](0034-dictation-on-the-mac.md)

## Context

Talking to agents should be as easy as typing (spec item 11: dictation in every chat and comment
box). Claude Code's `/voice` can't be reused: it belongs to the interactive terminal and a
claude.ai sign-in. Anthropic's API has no speech input. The Web Speech API fails in Electron,
which has no Google speech service behind it.

The renderer's content security policy allows only its own origin (ADR 0002), and principle 10
says no cloud service may be required.

## Options

1. **Hosted streaming speech-to-text from the renderer.** The page would open the WebSocket
   itself, which means opening the CSP to an outside host and giving the page the API key.
2. **Hosted streaming speech-to-text from the main process.** The page captures the microphone
   and sends PCM over IPC; the main process holds the key and the socket. The CSP stays as it
   is, and the key never reaches the page.
3. **Local whisper.cpp.** Private and offline, but a native build and a model download per
   platform, and no streaming partials without more work.

Among hosted services, Deepgram and OpenAI both stream. Deepgram takes raw 16 kHz PCM over one
WebSocket, returns interim results, and takes key terms (`keyterm`) to bias recognition.

## Decision

Option 2, with Deepgram's `nova-3` model.

- The renderer captures the microphone's first channel through an AudioWorklet (a file of its
  own, so `script-src 'self'` allows it), downsamples it to 16 kHz 16-bit PCM and sends chunks
  of about 100 ms to the main process (`src/renderer/dictation/`).
- The main process streams them to `wss://api.deepgram.com/v1/listen` with interim results and
  sends the whole transcript so far back to the window each time it changes
  (`src/main/dictation.ts`). Stopping sends `CloseStream` and waits up to three seconds for the
  last words.
- **Hints:** each dictation passes as key terms the live state's project and agent names and the
  names of the files agents own, without extensions: words a speech model wouldn't know.
- **The key** is encrypted with Electron's `safeStorage` (the OS keychain) at
  `<home>/desktop/dictation-key.bin`, mode 0600. With no keychain it is refused, never stored
  in plain text. The page can save or forget it and ask whether one is kept, never read it.
- **Permissions:** the app's windows may use the microphone, not the camera or the screen. On
  macOS the main process asks the system for microphone access before a dictation starts.
- One dictation at a time per window. A closed window's dictation is cancelled.

## Consequences

- Dictation is opt-in: without a key, nothing is sent anywhere, and the rest of the app works.
  With one, what you say goes to Deepgram; the key form says so.
- The plan review and answer boxes (#53) and any later chat or comment box get the
  `Dictation` component when they are built.
- Local whisper.cpp stays a later, private option: the main process's stream is the one piece
  to swap, since the renderer only sends PCM and hears text back. Added by the amendment below.

## Amendment: whisper.cpp on this machine (#267, 2026-12-20)

Option 3 is added as a second engine, so dictation can work with no network and no key
(principle 10). Deepgram stays the default.

- **The engine** is chosen in the button's settings and kept in `<home>/desktop/dictation.json`.
  The renderer is unchanged apart from the settings: it still sends PCM and hears the whole
  transcript back. In the main process `DictationStream` (Deepgram) and `LocalStream`
  (`src/main/whisper.ts`) are two streams behind one interface.
- **The program** is whisper.cpp's `whisper-server`, found on the PATH or in Homebrew's folders
  (an app started from the Dock has a shorter PATH). It is not bundled: building it for every
  platform belongs to packaging (M7), and `brew install whisper-cpp` installs it. The first
  local dictation starts it on 127.0.0.1 with a free port, waits on `/health` until the model is
  loaded, and keeps it running, warm, until the app quits. One server serves every window.
- **The model** is `ggml-base.en.bin` (148 MB), downloaded once from whisper.cpp's Hugging Face
  repository into `<home>/desktop/whisper/`, through Electron's network stack, and kept only if
  its size and sha256 match. Base rather than small: each interim guess transcribes the piece
  again, so it has to run in well under a second on a laptop's CPU. English only, like the
  Deepgram setup.
- **Streaming:** whisper has no interim results, so `LocalStream` makes them. About every half
  second, once at least half a second more has been said, it transcribes the piece being said
  again for a guess. A piece longer than 20 seconds is cut at its quietest 100 ms in the last
  three seconds, and the part before the cut is transcribed once more as final words. On stop,
  the rest is transcribed as final, then the stream ends. One request is in flight at a time,
  so a slow machine guesses less often rather than falling behind.
- **Hints** become whisper's `prompt`: the names, then the last final words, since whisper keeps
  the end of a prompt that is too long.
- **Silence** (RMS under about -50 dBFS) is not sent: whisper makes up words for it. What it
  writes for sounds (`[BLANK_AUDIO]`, `(wind blowing)`) is dropped.

### Options not taken

- **A native binding** (an npm addon over whisper.cpp): one process, but another native module
  to rebuild for Electron, like node-pty, and none of them is maintained as well as whisper.cpp's
  own server.
- **`whisper-stream`:** it streams, but reads the microphone itself through SDL, not the PCM the
  renderer already sends, and would need a second microphone permission.
- **`whisper-cli` for each request:** no server, but it loads the model on every guess.

### Consequences

- With the local engine, nothing about a dictation leaves the machine. The model download is the
  one time it uses the network.
- Words appear about a second behind speech rather than word by word, and a word cut at a piece's
  boundary may be split; the cut at a quiet moment makes that rare.
- The user installs whisper.cpp; the settings say how. Bundling it is left to packaging.
