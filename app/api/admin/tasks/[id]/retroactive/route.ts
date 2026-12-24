/**
 * POST /api/admin/tasks/[id]/retroactive
 *
 * Preview or apply retroactive deadline/penalty edits on a Live task (PRD 8.2 #8).
 * Super Admin only; applying requires a 10+ character audit reason.
 */
import { ApiError, requireCapability } from "@/lib/admin/auth";
import { assertSameOrigin, ensureDynamicConnection, jsonError, readBody } from "@/lib/admin/http";
import { parseStrict, retroactiveTaskUpdateSchema } from "@/lib/admin/schemas";
import { getRepository } from "@/lib/repositories";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await ensureDynamicConnection();
  try {
    assertSameOrigin(request);
    const actor = await requireCapability("tasks.manage", request);
    const { id } = await params;
    const body = await readBody(request);
    const data = parseStrict(retroactiveTaskUpdateSchema, body);
    const repo = getRepository();

    const patch = {
      deadline: data.deadline,
      graceMinutes: data.graceMinutes,
      penaltyRate: data.penaltyRate,
      penaltyCap: data.penaltyCap,
      cutoffDays: data.cutoffDays,
    };

    if (data.mode === "apply") {
      if (!repo.applyRetroactiveTaskUpdate) {
        throw new ApiError(501, "NOT_IMPLEMENTED", "Retroactive updates are unavailable.");
      }
      const result = await repo.applyRetroactiveTaskUpdate(id, patch, data.reason!, actor);
      return Response.json(result);
    }

    if (!repo.previewRetroactiveTaskUpdate) {
      throw new ApiError(501, "NOT_IMPLEMENTED", "Retroactive preview is unavailable.");
    }
    const preview = await repo.previewRetroactiveTaskUpdate(id, patch);
    return Response.json(preview);
  } catch (error) {
    return jsonError(error);
  }
}
