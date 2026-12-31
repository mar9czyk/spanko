import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody, toErrorResponse } from "@/lib/server/apiResponse";
import { ApiAuthError, authenticateRequest } from "@/lib/server/auth";
import { ackAlarm, getGlobalStore, getStatus } from "@/lib/server/wakeMonitor";

const AckBodySchema = z.object({ alarmId: z.string().min(1).max(40) });

/**
 * POST /api/wake-listener/ack — potwierdzenie alarmu; gasi go na wszystkich urządzeniach gospodarstwa.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const { user } = await authenticateRequest(request);
    const { alarmId } = await parseJsonBody(request, AckBodySchema);
    const store = getGlobalStore();
    const nowMs = Date.now();
    if (!ackAlarm(store, user.household_id, alarmId, nowMs)) {
      throw new ApiAuthError("Nie znaleziono alarmu.", 404);
    }
    return NextResponse.json({ success: true, status: getStatus(store, user.household_id, nowMs) });
  } catch (error) {
    return toErrorResponse(error, "Nie udało się potwierdzić alarmu.");
  }
}
