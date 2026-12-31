import { alarmVolume } from "@/lib/wake-watchdog";

/** Cykl alarmu: dwa krótkie piski i przerwa. */
const CYCLE_MS = 1800;

/**
 * Głośny, powtarzany alarm na telefonie rodzica (Web Audio + wibracja).
 * Głośność narasta od umiarkowanej do pełnej w ~20 s.
 */
export class AlarmSound {
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAtMs = 0;

  constructor(private readonly context: AudioContext) {}

  get isPlaying(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer) return;
    this.startedAtMs = Date.now();
    this.playCycle();
    this.timer = setInterval(() => this.playCycle(), CYCLE_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    navigator.vibrate?.(0);
  }

  private playCycle(): void {
    const context = this.context;
    if (context.state === "suspended") void context.resume().catch(() => undefined);
    const volume = alarmVolume(Date.now() - this.startedAtMs);
    navigator.vibrate?.([300, 150, 300, 150, 300]);
    const now = context.currentTime;
    for (const [offset, freq] of [
      [0, 880],
      [0.45, 660],
      [0.9, 880],
    ] as const) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "square";
      oscillator.frequency.value = freq;
      const at = now + offset;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.05, volume * 0.6), at + 0.03);
      gain.gain.setValueAtTime(Math.max(0.05, volume * 0.6), at + 0.3);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.38);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.4);
    }
  }
}
