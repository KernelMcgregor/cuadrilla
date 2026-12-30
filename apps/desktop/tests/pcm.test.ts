import { describe, expect, it } from "vitest";

import { Chunker, loudness, Meter, TARGET_RATE, toPcm16 } from "../src/renderer/dictation/pcm";

describe("toPcm16", () => {
  it("keeps 16 kHz as it is, scaled to 16 bits and clipped", () => {
    const pcm = toPcm16(new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]), TARGET_RATE);
    expect([...pcm]).toEqual([0, 16383, -16384, 32767, -32768, 32767, -32768]);
  });

  it("averages each group of samples down to 16 kHz", () => {
    const pcm = toPcm16(new Float32Array([0.3, 0.6, 0.9, -0.3, -0.6, -0.9, 0.1]), 48000);
    expect(pcm.length).toBe(2); // the last sample waits for more
    expect(pcm[0]).toBe(Math.trunc(0.6 * 0x7fff));
    expect(pcm[1]).toBe(Math.trunc(-0.6 * 0x8000));
  });

  it("takes rates that don't divide evenly", () => {
    const second = new Float32Array(44100).fill(0.25);
    const pcm = toPcm16(second, 44100);
    expect(pcm.length).toBe(16000);
    expect(pcm.every((sample) => sample === Math.trunc(0.25 * 0x7fff))).toBe(true);
  });
});

describe("Chunker", () => {
  it("sends about a tenth of a second at a time, as 16 kHz PCM", () => {
    const sent: ArrayBuffer[] = [];
    const chunker = new Chunker(48000, (pcm) => sent.push(pcm));
    for (let i = 0; i < 37; i++) chunker.push(new Float32Array(128)); // 4736 samples: under 4800
    expect(sent).toEqual([]);
    chunker.push(new Float32Array(128)); // 4864
    expect(sent.map((pcm) => pcm.byteLength)).toEqual([1621 * 2]);
  });

  it("keeps what one output sample needs more of, and loses nothing over time", () => {
    const sent: ArrayBuffer[] = [];
    const chunker = new Chunker(44100, (pcm) => sent.push(pcm));
    for (let i = 0; i < 44100 / 147; i++) chunker.push(new Float32Array(147).fill(0.1));
    chunker.flush();
    const samples = sent.reduce((total, pcm) => total + pcm.byteLength / 2, 0);
    expect(Math.abs(samples - 16000)).toBeLessThanOrEqual(1);
  });

  it("sends nothing when there is nothing", () => {
    const sent: ArrayBuffer[] = [];
    const chunker = new Chunker(48000, (pcm) => sent.push(pcm));
    chunker.flush();
    chunker.push(new Float32Array(2)); // less than one output sample
    chunker.flush();
    expect(sent).toEqual([]);
  });
});

describe("Meter", () => {
  it("tells how loud each 50 ms was, whatever the size of the capture's blocks", () => {
    const levels: number[] = [];
    const meter = new Meter(1000, (level) => levels.push(level));
    meter.push(new Float32Array(30)); // silence
    expect(levels).toEqual([]);
    meter.push(new Float32Array(20));
    meter.push(new Float32Array(120).fill(0.5));
    expect(levels).toEqual([0, 1, 1]);
  });

  it("rises with the voice, from nothing in a quiet room", () => {
    const at = (amplitude: number) => loudness(new Float32Array(100).fill(amplitude));
    expect(at(0.001)).toBe(0);
    expect(at(0.01)).toBeGreaterThan(0.3);
    expect(at(0.05)).toBeGreaterThan(at(0.01));
    expect(at(1)).toBe(1);
  });
});
