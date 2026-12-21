// Runs on the audio thread: passes each block of the microphone's first channel to the page,
// which converts and sends it (capture.ts). Built as a file of its own, so the CSP's
// `script-src 'self'` allows it.

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: unknown): void;

class CaptureProcessor extends AudioWorkletProcessor {
  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (channel !== undefined && channel.length > 0) this.port.postMessage(channel.slice());
    return true;
  }
}

registerProcessor("openfleet-capture", CaptureProcessor);

export {};
