// The microphone's samples as dictation sends them: 16-bit PCM, mono, at 16 kHz (SAMPLE_RATE in
// src/main/dictation.ts), in chunks of about a tenth of a second.

export const TARGET_RATE = 16000;

/** Mono float samples at `rate` as 16-bit samples at 16 kHz: each one the mean of the input
 *  samples it covers, which also filters out what a lower rate can't carry. */
export function toPcm16(samples: Float32Array, rate: number): Int16Array {
  const ratio = rate / TARGET_RATE;
  const out = new Int16Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let at = start; at < end; at++) sum += samples[at];
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

/** Collects the capture's small blocks and sends them as PCM chunks of about `ms`. */
export class Chunker {
  private held: Float32Array[] = [];
  private count = 0;
  private readonly size: number;

  constructor(
    private readonly rate: number,
    private readonly send: (pcm: ArrayBuffer) => void,
    ms = 100,
  ) {
    this.size = Math.round((rate * ms) / 1000);
  }

  push(samples: Float32Array): void {
    this.held.push(samples);
    this.count += samples.length;
    if (this.count >= this.size) this.flush();
  }

  /** Sends what it holds; samples too few for one output sample wait for the next. */
  flush(): void {
    if (this.count === 0) return;
    const all = new Float32Array(this.count);
    let at = 0;
    for (const block of this.held) {
      all.set(block, at);
      at += block.length;
    }
    const pcm = toPcm16(all, this.rate);
    const used = Math.floor((pcm.length * this.rate) / TARGET_RATE);
    const rest = all.slice(used);
    this.held = rest.length > 0 ? [rest] : [];
    this.count = rest.length;
    if (pcm.length > 0) this.send(pcm.buffer as ArrayBuffer);
  }
}
