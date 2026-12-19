# ADR 0008: Dictation streams to Deepgram from the main process

**Status:** accepted, 2026-12-19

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
  to swap, since the renderer only sends PCM and hears text back.
