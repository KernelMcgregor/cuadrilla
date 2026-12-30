// The microphone, captured for dictation: its first channel, through an AudioWorklet, as PCM
// chunks, and how loud it is (pcm.ts). Nothing is played back.

import workletUrl from "./capture.worklet.ts?worker&url";
import { Chunker, Meter } from "./pcm";

export interface Capture {
  /** Sends what it still holds, then lets the microphone go. */
  stop(): void;
}

/** Starts capturing; throws when the microphone can't be had (refused, or none). */
export async function startCapture(
  send: (pcm: ArrayBuffer) => void,
  /** The voice's level, from 0 to 1, every LEVEL_MS. */
  level: (level: number) => void,
): Promise<Capture> {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const context = new AudioContext();
  const release = () => {
    for (const track of media.getTracks()) track.stop();
    void context.close();
  };
  try {
    await context.audioWorklet.addModule(workletUrl);
    const source = context.createMediaStreamSource(media);
    // No outputs: it is processed without being connected to the speakers.
    const node = new AudioWorkletNode(context, "cuadrilla-capture", { numberOfOutputs: 0 });
    const chunker = new Chunker(context.sampleRate, send);
    const meter = new Meter(context.sampleRate, level);
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      chunker.push(event.data);
      meter.push(event.data);
    };
    source.connect(node);
    return {
      stop() {
        node.port.onmessage = null;
        source.disconnect();
        chunker.flush();
        release();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
