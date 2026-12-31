import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody, toErrorResponse } from "@/lib/server/apiResponse";
import { ApiAuthError, authenticateRequest, getServiceClient } from "@/lib/server/auth";
import { readVapidConfig } from "@/lib/server/push";
import { countParentsOnline, getGlobalStore, raiseWakeAlarm } from "@/lib/server/wakeMonitor";
import { ensureWakeSweep, pushAlarm } from "@/lib/server/wakeSweep";
import type { ChildRecord } from "@/lib/types/database";

const WakeAlertBodySchema = z.object({
  childId: z.string().min(1),
  /** Subskrypcja telefonu, który nasłuchuje — on sam alertu nie dostaje. */
  senderEndpoint: z.string().max(1000).optional(),
});

/**
 * POST /api/push/wake-alert — telefon przy dziecku zgłasza możliwą pobudkę;
 * powiadomienie push idzie do pozostałych urządzeń gospodarstwa.
 *
 * @returns {Promise<NextResponse>} `sent` — liczba urządzeń, do których wysłano alert
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const { pb, user } = await authenticateRequest(request);
    const { childId, senderEndpoint } = await parseJsonBody(request, WakeAlertBodySchema);

    let child: ChildRecord;
    try {
      // Reguły kolekcji children ograniczają odczyt do własnego gospodarstwa.
      child = await pb.collection("children").getOne<ChildRecord>(childId);
    } catch {
      throw new ApiAuthError("Nie znaleziono dziecka.", 404);
    }

    const store = getGlobalStore();
    const nowMs = Date.now();
    ensureWakeSweep();
    const { alarm, isNew } = raiseWakeAlarm(store, user.household_id, child.id, nowMs);
    const parentsOnline = countParentsOnline(store, user.household_id, nowMs);
    const base = { success: true, alarmId: alarm.id, parentsOnline };
    if (!isNew) return NextResponse.json({ ...base, sent: 0, configured: true, throttled: true });

    const service = await getServiceClient();
    if (!service || !readVapidConfig()) {
      return NextResponse.json({ ...base, sent: 0, configured: false });
    }
    const sent = await pushAlarm(service, user.household_id, alarm, senderEndpoint);
    return NextResponse.json({ ...base, sent, configured: true });
  } catch (error) {
    return toErrorResponse(error, "Nie udało się wysłać powiadomienia.");
  }
}
