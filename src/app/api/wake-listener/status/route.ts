import { NextResponse } from "next/server";
import { z } from "zod";
import { toErrorResponse } from "@/lib/server/apiResponse";
import { ApiAuthError, authenticateRequest } from "@/lib/server/auth";
import { evaluateWatchdog, getGlobalStore, getStatus, touchParent } from "@/lib/server/wakeMonitor";
import { ensureWakeSweep } from "@/lib/server/wakeSweep";

const DeviceIdSchema = z.string().min(8).max(64);

/**
 * GET /api/wake-listener/status?deviceId=… — odpytywanie przez telefon rodzica w trybie alarmu.
 * Samo odpytanie oznacza telefon jako „obecny” (wtedy telefon przy łóżeczku wie, że ktoś słucha).
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const { user } = await authenticateRequest(request);
    const deviceId = DeviceIdSchema.safeParse(new URL(request.url).searchParams.get("deviceId"));
    if (!deviceId.success) throw new ApiAuthError("Brak identyfikatora urządzenia.", 400);
    const store = getGlobalStore();
    const nowMs = Date.now();
    ensureWakeSweep();
    touchParent(store, user.household_id, deviceId.data, nowMs);
    evaluateWatchdog(store, user.household_id, nowMs);
    return NextResponse.json({ success: true, status: getStatus(store, user.household_id, nowMs) });
  } catch (error) {
    return toErrorResponse(error, "Nie udało się pobrać stanu nasłuchu.");
  }
}
