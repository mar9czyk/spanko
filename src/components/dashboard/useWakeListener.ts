"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { WakeDetectedResult } from "@/lib/push-client";
import {
  computeRms,
  createWakeDetector,
  stepWakeDetector,
  WAKE_SENSITIVITY_PRESETS,
  type WakeSensitivity,
} from "@/lib/wake-detector";
import { ackWakeAlarm, sendHeartbeat } from "@/lib/wake-monitor-client";
import {
  BATTERY_LOW_LEVEL,
  HEARTBEAT_INTERVAL_MS,
  INITIAL_SILENCE_TRACKER,
  type ListenerProblem,
  stepSilenceTracker,
} from "@/lib/wake-watchdog";

export type WakeListenerStatus = "idle" | "starting" | "listening" | "detected" | "error";

export interface WakeListenerOptions {
  /** Czy nasłuch jest dozwolony (np. tylko w trakcie snu); false zatrzymuje go. */
  readonly enabled: boolean;
  /** Dziecko, którego dotyczy nasłuch (do sygnału „żyję”). */
  readonly childId: string;
  /**
   * Wywoływane po wykryciu pobudki. `notified: true` oznacza, że powiadomiono inny telefon —
   * wtedy telefon przy dziecku nie dzwoni i nasłuchuje dalej.
   */
  readonly onDetected: () => Promise<WakeDetectedResult>;
}
export type WakeListenerError = "unsupported" | "denied" | "failed";

const SAMPLE_INTERVAL_MS = 250;
const SENSITIVITY_STORAGE_KEY = "spanko.wakeSensitivity";

interface WakeLockSentinelLike {
  release: () => Promise<void>;
  addEventListener?: (type: "release", listener: () => void) => void;
}

interface BatteryManagerLike {
  readonly level: number;
  readonly charging: boolean;
}

async function readBattery(): Promise<BatteryManagerLike | null> {
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
  try {
    return (await nav.getBattery?.()) ?? null;
  } catch {
    return null;
  }
}

function readStoredSensitivity(): WakeSensitivity {
  try {
    const stored = localStorage.getItem(SENSITIVITY_STORAGE_KEY);
    if (stored === "low" || stored === "medium" || stored === "high") return stored;
  } catch {
    // localStorage niedostępny (tryb prywatny) — zostajemy przy domyślnej czułości.
  }
  return "medium";
}

async function requestScreenWakeLock(): Promise<WakeLockSentinelLike | null> {
  const wakeLock = (
    navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
    }
  ).wakeLock;
  if (!wakeLock) return null;
  try {
    return await wakeLock.request("screen");
  } catch {
    return null;
  }
}

/** Krótka wibracja i cichy, ciepły dźwięk na telefonie rodzica. */
function playWakeAlert(context: AudioContext | null) {
  navigator.vibrate?.([400, 200, 400, 200, 400]);
  if (!context) return;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = "sine";
  oscillator.frequency.value = 440;
  gain.gain.setValueAtTime(0.0001, context.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.25, context.currentTime + 0.1);
  gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 1.2);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + 1.3);
}

/**
 * Nasłuch mikrofonu w poszukiwaniu pobudki dziecka. Dźwięk jest analizowany wyłącznie
 * lokalnie (poziom głośności), nic nie jest nagrywane ani wysyłane.
 *
 * @param options - Zgoda na nasłuch i powiadomienie innego telefonu
 */
export function useWakeListener({ enabled, childId, onDetected }: WakeListenerOptions) {
  const [status, setStatus] = useState<WakeListenerStatus>("idle");
  const [error, setError] = useState<WakeListenerError | null>(null);
  const [level, setLevel] = useState(0);
  const [sensitivity, setSensitivityState] = useState<WakeSensitivity>("medium");
  const [lastNotifiedAt, setLastNotifiedAt] = useState<Date | null>(null);
  const [problems, setProblems] = useState<readonly ListenerProblem[]>([]);
  const [parentsOnline, setParentsOnline] = useState(0);
  const [ackedAt, setAckedAt] = useState<Date | null>(null);
  const childIdRef = useRef(childId);
  childIdRef.current = childId;
  const alarmIdRef = useRef<string | null>(null);
  const silenceRef = useRef(INITIAL_SILENCE_TRACKER);
  const frozenRef = useRef(false);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const sensitivityRef = useRef<WakeSensitivity>("medium");
  const detectorRef = useRef(createWakeDetector(0));
  const isActiveRef = useRef(false);

  useEffect(() => {
    const stored = readStoredSensitivity();
    sensitivityRef.current = stored;
    setSensitivityState(stored);
  }, []);

  /** Zbiera stan zdrowia nasłuchu i wysyła sygnał „żyję”. */
  const beat = useCallback(async () => {
    if (!isActiveRef.current) return;
    const found: ListenerProblem[] = [];
    const track = streamRef.current?.getAudioTracks()[0];
    if (!track || track.readyState === "ended") found.push("mic_ended");
    else if (track.muted || !track.enabled) found.push("mic_muted");
    if (contextRef.current && contextRef.current.state !== "running") found.push("audio_suspended");
    if (frozenRef.current) found.push("silent");
    if (document.visibilityState !== "visible") found.push("hidden");
    if (!wakeLockRef.current) found.push("no_wake_lock");
    const battery = await readBattery();
    if (battery && !battery.charging && battery.level <= BATTERY_LOW_LEVEL) {
      found.push("battery_low");
    }
    if (!isActiveRef.current) return;
    setProblems(found);
    const result = await sendHeartbeat({
      childId: childIdRef.current,
      active: true,
      problems: found,
      batteryLevel: battery?.level ?? null,
      charging: battery?.charging ?? null,
    });
    if (!result || !isActiveRef.current) return;
    setParentsOnline(result.parentsOnline);
    const alarm = result.status.alarm;
    if (alarm && alarm.id === alarmIdRef.current && alarm.ackedAtMs !== null) {
      setAckedAt(new Date(alarm.ackedAtMs));
    }
  }, []);

  const stop = useCallback(() => {
    if (isActiveRef.current) {
      void sendHeartbeat({
        childId: childIdRef.current,
        active: false,
        problems: [],
        batteryLevel: null,
        charging: null,
      });
    }
    isActiveRef.current = false;
    if (intervalRef.current) clearInterval(intervalRef.current);
    intervalRef.current = null;
    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    heartbeatRef.current = null;
    alarmIdRef.current = null;
    frozenRef.current = false;
    silenceRef.current = INITIAL_SILENCE_TRACKER;
    setProblems([]);
    setAckedAt(null);
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    void contextRef.current?.close().catch(() => undefined);
    contextRef.current = null;
    void wakeLockRef.current?.release().catch(() => undefined);
    wakeLockRef.current = null;
    setLevel(0);
    setLastNotifiedAt(null);
    setStatus("idle");
  }, []);

  const start = useCallback(async () => {
    if (isActiveRef.current) return;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      setError("unsupported");
      setStatus("error");
      return;
    }
    isActiveRef.current = true;
    setStatus("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (!isActiveRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const context = new AudioContext();
      await context.resume();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      context.createMediaStreamSource(stream).connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);

      streamRef.current = stream;
      contextRef.current = context;
      wakeLockRef.current = await requestScreenWakeLock();
      wakeLockRef.current?.addEventListener?.("release", () => {
        wakeLockRef.current = null;
        void beat();
      });
      detectorRef.current = createWakeDetector(Date.now());
      silenceRef.current = INITIAL_SILENCE_TRACKER;
      frozenRef.current = false;
      const audioTrack = stream.getAudioTracks()[0];
      for (const eventName of ["ended", "mute", "unmute"] as const) {
        audioTrack?.addEventListener(eventName, () => void beat());
      }
      context.addEventListener("statechange", () => void beat());

      intervalRef.current = setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        const rms = computeRms(buffer);
        const silence = stepSilenceTracker(silenceRef.current, rms, Date.now());
        silenceRef.current = silence.tracker;
        frozenRef.current = silence.frozen;
        if (contextRef.current?.state === "suspended") {
          void contextRef.current.resume().catch(() => undefined);
        }
        const step = stepWakeDetector(
          detectorRef.current,
          rms,
          Date.now(),
          WAKE_SENSITIVITY_PRESETS[sensitivityRef.current],
        );
        detectorRef.current = step.state;
        setLevel(rms);
        if (step.triggered) {
          void onDetectedRef.current().then((result) => {
            if (!isActiveRef.current) return;
            alarmIdRef.current = result.alarmId;
            setAckedAt(null);
            if (result.notified) {
              setLastNotifiedAt(new Date());
              return;
            }
            // Nikogo nie powiadomiono — alarmujemy na tym telefonie.
            playWakeAlert(contextRef.current);
            setStatus("detected");
          });
        }
      }, SAMPLE_INTERVAL_MS);
      setStatus("listening");
      void beat();
      heartbeatRef.current = setInterval(() => void beat(), HEARTBEAT_INTERVAL_MS);
    } catch (caught) {
      stop();
      const denied =
        caught instanceof DOMException &&
        (caught.name === "NotAllowedError" || caught.name === "SecurityError");
      setError(denied ? "denied" : "failed");
      setStatus("error");
    }
  }, [stop, beat]);

  /** Fałszywy alarm albo wpis zapisany — wracamy do nasłuchu. */
  const resume = useCallback(() => {
    // Gasimy alarm także na telefonach rodzica.
    if (alarmIdRef.current) void ackWakeAlarm(alarmIdRef.current);
    if (isActiveRef.current) setStatus("listening");
  }, []);

  const setSensitivity = useCallback((value: WakeSensitivity) => {
    sensitivityRef.current = value;
    setSensitivityState(value);
    try {
      localStorage.setItem(SENSITIVITY_STORAGE_KEY, value);
    } catch {
      // Brak trwałego zapisu nie blokuje zmiany czułości w bieżącej sesji.
    }
  }, []);

  // Przeglądarka zwalnia blokadę wygaszania po powrocie z tła — odnawiamy ją.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible" && isActiveRef.current) {
        void requestScreenWakeLock().then((lock) => {
          wakeLockRef.current = lock;
          void beat();
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [beat]);

  useEffect(() => {
    if (!enabled) stop();
  }, [enabled, stop]);

  useEffect(() => stop, [stop]);

  return {
    status,
    error,
    level,
    lastNotifiedAt,
    problems,
    parentsOnline,
    ackedAt,
    sensitivity,
    setSensitivity,
    start,
    stop,
    resume,
  };
}
