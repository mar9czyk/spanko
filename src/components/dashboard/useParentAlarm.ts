"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlarmSound } from "@/lib/alarm-sound";
import type { MonitorStatus } from "@/lib/server/wakeMonitor";
import { ackWakeAlarm, fetchMonitorStatus } from "@/lib/wake-monitor-client";

const ARMED_STORAGE_KEY = "spanko.parentAlarm.armed";
const POLL_INTERVAL_MS = 5000;
/** Tyle bez udanego odpytania serwera uznajemy, że telefon rodzica jest offline. */
const OFFLINE_AFTER_MS = 30_000;

interface WakeLockLike {
  release: () => Promise<void>;
}

async function requestWakeLock(): Promise<WakeLockLike | null> {
  const wakeLock = (
    navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockLike> } }
  ).wakeLock;
  try {
    return (await wakeLock?.request("screen")) ?? null;
  } catch {
    return null;
  }
}

function readArmed(): boolean {
  try {
    return localStorage.getItem(ARMED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeArmed(value: boolean): void {
  try {
    if (value) localStorage.setItem(ARMED_STORAGE_KEY, "1");
    else localStorage.removeItem(ARMED_STORAGE_KEY);
  } catch {
    // Bez localStorage tryb alarmu działa tylko do przeładowania strony.
  }
}

/**
 * Tryb alarmu na telefonie rodzica (np. na nocnej szafce): odpytuje serwer i gra głośny,
 * narastający alarm, dopóki ktoś go nie potwierdzi na którymkolwiek urządzeniu.
 */
export function useParentAlarm() {
  const [armed, setArmed] = useState(false);
  const [status, setStatus] = useState<MonitorStatus | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [offline, setOffline] = useState(false);
  const contextRef = useRef<AudioContext | null>(null);
  const soundRef = useRef<AlarmSound | null>(null);
  const wakeLockRef = useRef<WakeLockLike | null>(null);
  const lastOkMsRef = useRef(0);

  const activeAlarm = status?.alarm && status.alarm.ackedAtMs === null ? status.alarm : null;

  const ensureAudio = useCallback(async () => {
    if (!contextRef.current) {
      contextRef.current = new AudioContext();
      soundRef.current = new AlarmSound(contextRef.current);
    }
    await contextRef.current.resume().catch(() => undefined);
    setAudioBlocked(contextRef.current.state !== "running");
  }, []);

  const arm = useCallback(async () => {
    await ensureAudio();
    wakeLockRef.current = await requestWakeLock();
    lastOkMsRef.current = Date.now();
    writeArmed(true);
    setArmed(true);
  }, [ensureAudio]);

  const disarm = useCallback(() => {
    soundRef.current?.stop();
    void contextRef.current?.close().catch(() => undefined);
    contextRef.current = null;
    soundRef.current = null;
    void wakeLockRef.current?.release().catch(() => undefined);
    wakeLockRef.current = null;
    writeArmed(false);
    setArmed(false);
    setStatus(null);
    setAudioBlocked(false);
    setOffline(false);
  }, []);

  const ack = useCallback(async () => {
    const alarm = status?.alarm;
    if (!alarm) return;
    soundRef.current?.stop();
    setStatus((prev) =>
      prev?.alarm ? { ...prev, alarm: { ...prev.alarm, ackedAtMs: Date.now() } } : prev,
    );
    await ackWakeAlarm(alarm.id);
  }, [status]);

  // Po przeładowaniu strony wracamy do trybu alarmu; dźwięk odblokuje pierwsze dotknięcie.
  useEffect(() => {
    if (!readArmed()) return;
    lastOkMsRef.current = Date.now();
    void ensureAudio().then(async () => {
      wakeLockRef.current = await requestWakeLock();
      setArmed(true);
    });
  }, [ensureAudio]);

  useEffect(() => {
    if (!armed || !audioBlocked) return;
    const unlock = () => void ensureAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, [armed, audioBlocked, ensureAudio]);

  useEffect(() => {
    if (!armed) return;
    let cancelled = false;
    const poll = async () => {
      const next = await fetchMonitorStatus();
      if (cancelled) return;
      if (next) {
        lastOkMsRef.current = Date.now();
        setStatus(next);
        setOffline(false);
      } else if (Date.now() - lastOkMsRef.current > OFFLINE_AFTER_MS) {
        setOffline(true);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      void poll();
      void requestWakeLock().then((lock) => {
        wakeLockRef.current = lock;
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [armed]);

  useEffect(() => {
    const sound = soundRef.current;
    if (!sound) return;
    if (armed && activeAlarm) sound.start();
    else sound.stop();
  }, [armed, activeAlarm]);

  useEffect(
    () => () => {
      soundRef.current?.stop();
      void contextRef.current?.close().catch(() => undefined);
      void wakeLockRef.current?.release().catch(() => undefined);
    },
    [],
  );

  return { armed, status, activeAlarm, audioBlocked, offline, arm, disarm, ack };
}
