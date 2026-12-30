// Your voice as it is heard: a bar for each of the last levels of the microphone, the newest on
// the right.

/** About a second and a half of them (LEVEL_MS in pcm.ts). */
export const BARS = 28;

export function Waveform({ levels }: { levels: readonly number[] }) {
  const shown = [...Array<number>(BARS).fill(0), ...levels].slice(-BARS);
  return (
    <span className="waveform" aria-hidden>
      {shown.map((level, at) => (
        <span key={at} style={{ height: `${Math.round(level * 100)}%` }} />
      ))}
    </span>
  );
}
