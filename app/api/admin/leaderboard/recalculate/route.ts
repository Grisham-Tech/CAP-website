/**
 * POST /api/admin/leaderboard/recalculate
 *
 * Super Admin manual trigger to recalculate all participant totals and rankings.
 */
import { requireCapability } from "@/lib/admin/auth";
import { assertSameOrigin, ensureDynamicConnection, jsonError } from "@/lib/admin/http";
import { getRepository } from "@/lib/repositories";

export async function POST(request: Request) {
  await ensureDynamicConnection();
  try {
    assertSameOrigin(request);
    await requireCapability("leaderboard.manage", request);
    const repo = getRepository();
    await repo.recalculateTotalsAndRanks();
    const leaderboard = await repo.getLeaderboard();
    return Response.json({ ok: true, leaderboard });
  } catch (error) {
    return jsonError(error);
  }
}
