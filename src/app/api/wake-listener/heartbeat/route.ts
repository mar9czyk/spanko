import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody, toErrorResponse } from "@/lib/server/apiResponse";
import { authenticateRequest } from "@/lib/server/auth";
import {
  countParentsOnline,
  getGlobalStore,
  getStatus,
  recordHeartbeat,
} from "@/lib/server/wakeMonitor";
import { ensureWakeSweep } from "@/lib/server/wakeSweep";

const HeartbeatBodySchema = z.object({
  deviceId: z.string().min(8).max(64),
  childId: z.string().min(1).max(40),
  active: z.boolean(),
  problems: z
    .array(
      z.enum([
        "mic_ended",
        "mic_muted",
        "audio_suspended",
        "silent",
        "hidden",
        "no_wake_lock",
        "battery_low",
      ]),
    )
    .max(10),
  batteryLevel: z.number().min(0).max(1).nullable().default(null),
  charging: z.boolean().nullable().default(null),
});

/**
 * POST /api/wake-listener/heartbeat — sygnał „żyję” z telefonu przy łóżeczku.
 * Odpowiedź niesie stan alarmu (np. potwierdzenie przez rodzica) i liczbę telefonów rodzica.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const { user } = await authenticateRequest(request);
    const body = await parseJsonBody(request, HeartbeatBodySchema);
    const store = getGlobalStore();
    const nowMs = Date.now();
    ensureWakeSweep();
    recordHeartbeat(store, user.household_id, body, nowMs);
    return NextResponse.json({
      success: true,
      status: getStatus(store, user.household_id, nowMs),
      parentsOnline: countParentsOnline(store, user.household_id, nowMs, body.deviceId),
    });
  } catch (error) {
    return toErrorResponse(error, "Nie udało się zapisać sygnału nasłuchu.");
  }
}
