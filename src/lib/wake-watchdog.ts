/**
 * Wspólna logika watchdoga nasłuchu pobudki (telefon przy łóżeczku ↔ serwer ↔ telefon rodzica).
 *
 * @description
 * Czyste funkcje bez zależności od przeglądarki i serwera: klasyfikacja problemów zgłaszanych
 * w sygnale „żyję”, wykrywanie cyfrowej ciszy (zamrożony mikrofon) i krzywa głośności alarmu.
 */

/** Co może pójść nie tak na telefonie przy łóżeczku. */
export type ListenerProblem =
  | "mic_ended"
  | "mic_muted"
  | "audio_suspended"
  | "silent"
  | "hidden"
  | "no_wake_lock"
  | "battery_low";

/** Problemy, przy których nasłuch na pewno niczego nie usłyszy. */
export const CRITICAL_PROBLEMS: readonly ListenerProblem[] = [
  "mic_ended",
  "mic_muted",
  "audio_suspended",
  "silent",
];

export const HEARTBEAT_INTERVAL_MS = 15_000;
/** Brak sygnału „żyję” tak długo = niania przestała działać. */
export const HEARTBEAT_STALE_MS = 45_000;
/** Krytyczny problem musi się utrzymać tyle czasu, zanim wyślemy alarm awarii. */
export const CRITICAL_PROBLEM_GRACE_MS = 20_000;
/** Dokładnie zerowy sygnał mikrofonu tak długo oznacza zamrożony mikrofon. */
export const DIGITAL_SILENCE_MS = 30_000;
/** Poniżej tego poziomu baterii (bez ładowania) zgłaszamy ostrzeżenie. */
export const BATTERY_LOW_LEVEL = 0.2;

export function isCriticalProblem(problem: ListenerProblem): boolean {
  return CRITICAL_PROBLEMS.includes(problem);
}

export function hasCriticalProblem(problems: readonly ListenerProblem[]): boolean {
  return problems.some(isCriticalProblem);
}

export interface SilenceTracker {
  /** Od kiedy sygnał jest dokładnie zerowy (null: sygnał żyje). */
  readonly zeroSinceMs: number | null;
}

export const INITIAL_SILENCE_TRACKER: SilenceTracker = { zeroSinceMs: null };

/**
 * Śledzi cyfrowe zero: prawdziwy mikrofon zawsze ma choć odrobinę szumu, więc dokładnie
 * zerowy RMS przez dłuższy czas oznacza zamrożony strumień (np. system uśpił mikrofon).
 *
 * @param tracker - Poprzedni stan
 * @param rms - Poziom RMS bieżącej próbki
 * @param nowMs - Czas próbki
 * @returns Nowy stan i informacja, czy cisza trwa dość długo, by uznać ją za awarię
 */
export function stepSilenceTracker(
  tracker: SilenceTracker,
  rms: number,
  nowMs: number,
): { readonly tracker: SilenceTracker; readonly frozen: boolean } {
  if (rms > 0) return { tracker: INITIAL_SILENCE_TRACKER, frozen: false };
  const zeroSinceMs = tracker.zeroSinceMs ?? nowMs;
  return {
    tracker: { zeroSinceMs },
    frozen: nowMs - zeroSinceMs >= DIGITAL_SILENCE_MS,
  };
}

/**
 * Głośność alarmu u rodzica: zaczyna się od umiarkowanej i narasta do pełnej,
 * żeby nie przestraszyć, a jednak w końcu obudzić.
 *
 * @param elapsedMs - Czas od startu alarmu
 * @returns Wzmocnienie 0–1
 */
export function alarmVolume(elapsedMs: number): number {
  const START = 0.35;
  const RAMP_MS = 20_000;
  if (elapsedMs <= 0) return START;
  if (elapsedMs >= RAMP_MS) return 1;
  return START + (1 - START) * (elapsedMs / RAMP_MS);
}
