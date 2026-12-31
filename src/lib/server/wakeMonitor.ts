/**
 * Stan nasłuchu pobudki w pamięci procesu serwera: sygnał „żyję” telefonu przy łóżeczku,
 * aktywny alarm i obecność telefonów rodzica.
 *
 * @description
 * Stan jest krótkotrwały (sekundy–godziny jednej nocy), dlatego nie trafia do PocketBase.
 * Po restarcie serwera telefon przy łóżeczku odtwarza go sam przy następnym sygnale „żyję”.
 * Wszystkie funkcje przyjmują magazyn i czas, więc są w pełni testowalne.
 */
import {
  CRITICAL_PROBLEM_GRACE_MS,
  HEARTBEAT_STALE_MS,
  hasCriticalProblem,
  type ListenerProblem,
} from "@/lib/wake-watchdog";

export type AlarmKind = "wake" | "listener_down";

export interface WakeAlarm {
  readonly id: string;
  readonly kind: AlarmKind;
  readonly childId: string;
  readonly raisedAtMs: number;
  readonly ackedAtMs: number | null;
  /** Kiedy ostatnio wysłano push (do powtarzania, dopóki nikt nie potwierdzi). */
  readonly lastPushAtMs: number | null;
  readonly pushCount: number;
}

export interface ListenerState {
  readonly deviceId: string;
  readonly childId: string;
  readonly startedAtMs: number;
  readonly lastSeenMs: number;
  readonly problems: readonly ListenerProblem[];
  /** Od kiedy trwa krytyczny problem (null: brak). */
  readonly criticalSinceMs: number | null;
  /** Kiedy zgłoszono alarm awarii dla bieżącej awarii (null: brak awarii). */
  readonly downAlarmedAtMs: number | null;
  readonly batteryLevel: number | null;
  readonly charging: boolean | null;
}

export interface HouseholdMonitor {
  listener: ListenerState | null;
  alarm: WakeAlarm | null;
  /** Ostatni kontakt telefonów rodzica w trybie alarmu: deviceId → czas. */
  readonly parents: Map<string, number>;
  nextAlarmSeq: number;
}

export type MonitorStore = Map<string, HouseholdMonitor>;

export interface HeartbeatReport {
  readonly deviceId: string;
  readonly childId: string;
  readonly active: boolean;
  readonly problems: readonly ListenerProblem[];
  readonly batteryLevel: number | null;
  readonly charging: boolean | null;
}

/** Telefon rodzica uznajemy za obecny, jeśli odpytał serwer w tym czasie. */
export const PARENT_PRESENCE_MS = 20_000;
/** Minimalny odstęp między kolejnymi alarmami pobudki, jeśli poprzedni nie został potwierdzony. */
export const WAKE_ALARM_REUSE_MS = 30_000;
/** Co ile powtarzamy push, dopóki alarm nie zostanie potwierdzony. */
export const PUSH_REPEAT_MS = 60_000;
export const MAX_PUSH_REPEATS = 8;
/** Potwierdzony alarm jest jeszcze tyle widoczny, by inne telefony zdążyły się wyciszyć. */
export const ACK_VISIBLE_MS = 60_000;

const globalKey = "__spankoWakeMonitorStore";

/** Magazyn współdzielony przez wszystkie route handlery w procesie. */
export function getGlobalStore(): MonitorStore {
  const holder = globalThis as unknown as Record<string, MonitorStore | undefined>;
  let store = holder[globalKey];
  if (!store) {
    store = new Map();
    holder[globalKey] = store;
  }
  return store;
}

function getHousehold(store: MonitorStore, householdId: string): HouseholdMonitor {
  let monitor = store.get(householdId);
  if (!monitor) {
    monitor = { listener: null, alarm: null, parents: new Map(), nextAlarmSeq: 1 };
    store.set(householdId, monitor);
  }
  return monitor;
}

function newAlarm(monitor: HouseholdMonitor, kind: AlarmKind, childId: string, nowMs: number) {
  const alarm: WakeAlarm = {
    id: `${nowMs.toString(36)}-${monitor.nextAlarmSeq++}`,
    kind,
    childId,
    raisedAtMs: nowMs,
    ackedAtMs: null,
    lastPushAtMs: null,
    pushCount: 0,
  };
  monitor.alarm = alarm;
  return alarm;
}

/**
 * Zapisuje sygnał „żyję” z telefonu przy łóżeczku. `active: false` oznacza celowe
 * zakończenie nasłuchu — to nie awaria i nie wywołuje alarmu.
 */
export function recordHeartbeat(
  store: MonitorStore,
  householdId: string,
  report: HeartbeatReport,
  nowMs: number,
): void {
  const monitor = getHousehold(store, householdId);
  if (!report.active) {
    if (monitor.listener?.deviceId === report.deviceId) monitor.listener = null;
    // Celowe zakończenie gasi alarm awarii (rodzic sam wyłączył nasłuch).
    if (monitor.alarm?.kind === "listener_down" && !monitor.alarm.ackedAtMs) {
      monitor.alarm = { ...monitor.alarm, ackedAtMs: nowMs };
    }
    return;
  }
  const previous = monitor.listener?.deviceId === report.deviceId ? monitor.listener : null;
  const critical = hasCriticalProblem(report.problems);
  monitor.listener = {
    deviceId: report.deviceId,
    childId: report.childId,
    startedAtMs: previous?.startedAtMs ?? nowMs,
    lastSeenMs: nowMs,
    problems: report.problems,
    criticalSinceMs: critical ? (previous?.criticalSinceMs ?? nowMs) : null,
    // Awaria trwa, dopóki nasłuch nie zgłosi się zdrowy; dopiero wtedy kolejna awaria alarmuje znów.
    downAlarmedAtMs: critical ? (previous?.downAlarmedAtMs ?? null) : null,
    batteryLevel: report.batteryLevel,
    charging: report.charging,
  };
  // Nasłuch wrócił do zdrowia — alarm awarii przestaje być aktualny.
  if (!critical && monitor.alarm?.kind === "listener_down" && !monitor.alarm.ackedAtMs) {
    monitor.alarm = { ...monitor.alarm, ackedAtMs: nowMs };
  }
}

/**
 * Sprawdza, czy aktywny nasłuch przestał działać; w razie awarii zakłada alarm
 * (raz na awarię). Wywoływane cyklicznie i przy każdym odpytaniu o status.
 *
 * @returns Nowy alarm awarii albo null
 */
export function evaluateWatchdog(
  store: MonitorStore,
  householdId: string,
  nowMs: number,
): WakeAlarm | null {
  const monitor = store.get(householdId);
  const listener = monitor?.listener;
  if (!monitor || !listener) return null;
  const stale = nowMs - listener.lastSeenMs > HEARTBEAT_STALE_MS;
  const criticalLong =
    listener.criticalSinceMs !== null &&
    nowMs - listener.criticalSinceMs >= CRITICAL_PROBLEM_GRACE_MS;
  if (!stale && !criticalLong) return null;
  if (listener.downAlarmedAtMs !== null) return null;
  monitor.listener = { ...listener, downAlarmedAtMs: nowMs };
  return newAlarm(monitor, "listener_down", listener.childId, nowMs);
}

/**
 * Zgłasza możliwą pobudkę. Nieodebrany alarm sprzed chwili jest używany ponownie.
 *
 * @returns Alarm i informacja, czy jest nowy (nowy wymaga natychmiastowego pusha)
 */
export function raiseWakeAlarm(
  store: MonitorStore,
  householdId: string,
  childId: string,
  nowMs: number,
): { readonly alarm: WakeAlarm; readonly isNew: boolean } {
  const monitor = getHousehold(store, householdId);
  const current = monitor.alarm;
  if (
    current &&
    current.kind === "wake" &&
    current.ackedAtMs === null &&
    nowMs - current.raisedAtMs < WAKE_ALARM_REUSE_MS
  ) {
    return { alarm: current, isNew: false };
  }
  return { alarm: newAlarm(monitor, "wake", childId, nowMs), isNew: true };
}

/** Potwierdza alarm (parent „słyszę” albo telefon przy łóżeczku „to nic”). */
export function ackAlarm(
  store: MonitorStore,
  householdId: string,
  alarmId: string,
  nowMs: number,
): boolean {
  const monitor = store.get(householdId);
  if (!monitor?.alarm || monitor.alarm.id !== alarmId) return false;
  if (monitor.alarm.ackedAtMs === null) monitor.alarm = { ...monitor.alarm, ackedAtMs: nowMs };
  return true;
}

/** Zapisuje, że alarmowi wysłano push (do licznika powtórzeń). */
export function markAlarmPushed(
  store: MonitorStore,
  householdId: string,
  alarmId: string,
  nowMs: number,
): void {
  const monitor = store.get(householdId);
  if (!monitor?.alarm || monitor.alarm.id !== alarmId) return;
  monitor.alarm = {
    ...monitor.alarm,
    lastPushAtMs: nowMs,
    pushCount: monitor.alarm.pushCount + 1,
  };
}

/** Czy alarm wymaga ponownego pusha (nikt nie potwierdził, minęła minuta). */
export function alarmNeedsPushRepeat(alarm: WakeAlarm | null, nowMs: number): boolean {
  if (!alarm || alarm.ackedAtMs !== null || alarm.lastPushAtMs === null) return false;
  return nowMs - alarm.lastPushAtMs >= PUSH_REPEAT_MS && alarm.pushCount < MAX_PUSH_REPEATS;
}

/** Odnotowuje obecność telefonu rodzica w trybie alarmu. */
export function touchParent(
  store: MonitorStore,
  householdId: string,
  deviceId: string,
  nowMs: number,
): void {
  getHousehold(store, householdId).parents.set(deviceId, nowMs);
}

/** Ile telefonów rodzica (poza podanym) jest teraz w trybie alarmu. */
export function countParentsOnline(
  store: MonitorStore,
  householdId: string,
  nowMs: number,
  excludeDeviceId?: string,
): number {
  const monitor = store.get(householdId);
  if (!monitor) return 0;
  let count = 0;
  for (const [deviceId, seenMs] of monitor.parents) {
    if (deviceId !== excludeDeviceId && nowMs - seenMs <= PARENT_PRESENCE_MS) count++;
  }
  return count;
}

export interface MonitorStatus {
  readonly alarm: {
    readonly id: string;
    readonly kind: AlarmKind;
    readonly childId: string;
    readonly raisedAtMs: number;
    readonly ackedAtMs: number | null;
  } | null;
  readonly listener: {
    readonly active: boolean;
    readonly lastSeenAgoMs: number;
    readonly stale: boolean;
    readonly problems: readonly ListenerProblem[];
    readonly batteryLevel: number | null;
    readonly charging: boolean | null;
  } | null;
}

/** Widok stanu dla klienta (alarm potwierdzony znika po `ACK_VISIBLE_MS`). */
export function getStatus(store: MonitorStore, householdId: string, nowMs: number): MonitorStatus {
  const monitor = store.get(householdId);
  if (!monitor) return { alarm: null, listener: null };
  const alarm = monitor.alarm;
  const visible = alarm && (alarm.ackedAtMs === null || nowMs - alarm.ackedAtMs <= ACK_VISIBLE_MS);
  const listener = monitor.listener;
  return {
    alarm:
      alarm && visible
        ? {
            id: alarm.id,
            kind: alarm.kind,
            childId: alarm.childId,
            raisedAtMs: alarm.raisedAtMs,
            ackedAtMs: alarm.ackedAtMs,
          }
        : null,
    listener: listener
      ? {
          active: true,
          lastSeenAgoMs: nowMs - listener.lastSeenMs,
          stale: nowMs - listener.lastSeenMs > HEARTBEAT_STALE_MS,
          problems: listener.problems,
          batteryLevel: listener.batteryLevel,
          charging: listener.charging,
        }
      : null,
  };
}
