/**
 * Cykliczny watchdog nasłuchu pobudki: co kilkanaście sekund sprawdza wszystkie gospodarstwa,
 * zakłada alarm „niania przestała działać” i powtarza push, dopóki alarm nie zostanie potwierdzony.
 */
import type PocketBase from "pocketbase";
import { getServiceClient } from "@/lib/server/auth";
import {
  type PushSubscriptionRecord,
  readVapidConfig,
  selectWakeAlertRecipients,
  sendWakeAlert,
} from "@/lib/server/push";
import {
  alarmNeedsPushRepeat,
  evaluateWatchdog,
  getGlobalStore,
  markAlarmPushed,
  type WakeAlarm,
} from "@/lib/server/wakeMonitor";
import type { ChildRecord } from "@/lib/types/database";

const SWEEP_INTERVAL_MS = 15_000;
const sweepKey = "__spankoWakeSweepTimer";

/** Wysyła push o alarmie do wszystkich urządzeń gospodarstwa (z wyjątkiem opcjonalnego nadawcy). */
export async function pushAlarm(
  service: PocketBase,
  householdId: string,
  alarm: WakeAlarm,
  senderEndpoint?: string,
): Promise<number> {
  if (!readVapidConfig()) return 0;
  const child = await service
    .collection("children")
    .getOne<ChildRecord>(alarm.childId)
    .catch(() => null);
  const subscriptions = await service
    .collection("push_subscriptions")
    .getFullList<PushSubscriptionRecord>({
      filter: service.filter("household_id = {:household}", { household: householdId }),
    });
  const recipients = selectWakeAlertRecipients(subscriptions, senderEndpoint);
  const sent = await sendWakeAlert(service, recipients, child?.name ?? "", alarm.kind);
  markAlarmPushed(getGlobalStore(), householdId, alarm.id, Date.now());
  return sent;
}

async function sweepOnce(): Promise<void> {
  const store = getGlobalStore();
  const nowMs = Date.now();
  const service = await getServiceClient();
  for (const [householdId, monitor] of store) {
    const raised = evaluateWatchdog(store, householdId, nowMs);
    const repeat = alarmNeedsPushRepeat(monitor.alarm, nowMs);
    const target = raised ?? (repeat ? monitor.alarm : null);
    if (!target || !service) continue;
    await pushAlarm(service, householdId, target).catch(() => undefined);
  }
}

/** Uruchamia sweep raz na proces serwera (bezpieczne przy wielokrotnym wywołaniu). */
export function ensureWakeSweep(): void {
  const holder = globalThis as unknown as Record<
    string,
    ReturnType<typeof setInterval> | undefined
  >;
  if (holder[sweepKey]) return;
  const timer = setInterval(() => {
    void sweepOnce().catch(() => undefined);
  }, SWEEP_INTERVAL_MS);
  timer.unref?.();
  holder[sweepKey] = timer;
}
