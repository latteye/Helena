let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export type ChimeKind = "complete" | "attention";

export function playNotificationChime(kind: ChimeKind = "complete"): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const notes =
      kind === "attention"
        ? [
            { freq: 587.33, start: 0, dur: 0.14, gain: 0.11 }, // D5
            { freq: 880.0, start: 0.12, dur: 0.22, gain: 0.12 }, // A5
          ]
        : [
            { freq: 523.25, start: 0, dur: 0.12, gain: 0.09 }, // C5
            { freq: 659.25, start: 0.1, dur: 0.18, gain: 0.1 }, // E5
            { freq: 783.99, start: 0.2, dur: 0.24, gain: 0.09 }, // G5
          ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(note.gain, now + note.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + note.start + note.dur,
      );

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
  } catch {
    // Audio playback may be blocked until user interaction; ignore gracefully.
  }
}
