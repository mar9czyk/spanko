import { describe, expect, it } from "vitest";
import {
  alarmVolume,
  DIGITAL_SILENCE_MS,
  hasCriticalProblem,
  INITIAL_SILENCE_TRACKER,
  stepSilenceTracker,
} from "../wake-watchdog";

describe("stepSilenceTracker", () => {
  it("uznaje zamrożony mikrofon po dłuższym cyfrowym zerze", () => {
    let tracker = INITIAL_SILENCE_TRACKER;
    let frozen = false;
    for (let t = 0; t <= DIGITAL_SILENCE_MS; t += 1000) {
      ({ tracker, frozen } = stepSilenceTracker(tracker, 0, t));
    }
    expect(frozen).toBe(true);
  });

  it("choćby minimalny szum zeruje licznik", () => {
    let tracker = INITIAL_SILENCE_TRACKER;
    for (let t = 0; t < 20_000; t += 1000) tracker = stepSilenceTracker(tracker, 0, t).tracker;
    const alive = stepSilenceTracker(tracker, 0.0001, 21_000);
    expect(alive.frozen).toBe(false);
    expect(alive.tracker.zeroSinceMs).toBeNull();
  });
});

describe("alarmVolume", () => {
  it("narasta od umiarkowanej do pełnej głośności", () => {
    expect(alarmVolume(0)).toBeCloseTo(0.35);
    expect(alarmVolume(10_000)).toBeGreaterThan(alarmVolume(0));
    expect(alarmVolume(25_000)).toBe(1);
  });
});

describe("hasCriticalProblem", () => {
  it("odróżnia awarie od ostrzeżeń", () => {
    expect(hasCriticalProblem(["mic_muted"])).toBe(true);
    expect(hasCriticalProblem(["hidden", "battery_low", "no_wake_lock"])).toBe(false);
  });
});
