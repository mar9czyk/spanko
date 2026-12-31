import { authorizedFetch } from "@/lib/client-data";
import type { MonitorStatus } from "@/lib/server/wakeMonitor";
import type { ListenerProblem } from "@/lib/wake-watchdog";

const DEVICE_ID_KEY = "spanko.deviceId";

/** Stały identyfikator tego urządzenia (do rozróżnienia telefonów w gospodarstwie). */
export function getDeviceId(): string {
  try {
    const stored = localStorage.getItem(DEVICE_ID_KEY);
    if (stored && stored.length >= 8) return stored;
    const created = crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

export interface HeartbeatPayload {
  readonly childId: string;
  readonly active: boolean;
  readonly problems: readonly ListenerProblem[];
  readonly batteryLevel: number | null;
  readonly charging: boolean | null;
}

export interface HeartbeatResult {
  readonly status: MonitorStatus;
  readonly parentsOnline: number;
}

/** Wysyła sygnał „żyję”; null przy błędzie sieci (kolejny sygnał spróbuje ponownie). */
export async function sendHeartbeat(payload: HeartbeatPayload): Promise<HeartbeatResult | null> {
  try {
    const response = await authorizedFetch("/api/wake-listener/heartbeat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: getDeviceId(), ...payload }),
      keepalive: true,
    });
    if (!response.ok) return null;
    return (await response.json()) as HeartbeatResult;
  } catch {
    return null;
  }
}

/** Pobiera stan nasłuchu i alarmu (telefon rodzica w trybie alarmu). */
export async function fetchMonitorStatus(): Promise<MonitorStatus | null> {
  try {
    const response = await authorizedFetch(
      `/api/wake-listener/status?deviceId=${encodeURIComponent(getDeviceId())}`,
    );
    if (!response.ok) return null;
    return ((await response.json()) as { status: MonitorStatus }).status;
  } catch {
    return null;
  }
}

/** Potwierdza alarm na wszystkich urządzeniach. */
export async function ackWakeAlarm(alarmId: string): Promise<boolean> {
  try {
    const response = await authorizedFetch("/api/wake-listener/ack", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alarmId }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
