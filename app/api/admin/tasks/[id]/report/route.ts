/**
 * GET /api/admin/tasks/[id]/report
 *
 * Returns 8 report counts + participant submission drilldown (PRD 6.2 D & 9.7).
 */
import { requireCapability } from "@/lib/admin/auth";
import { getRepository } from "@/lib/repositories";
import { jsonError, ensureDynamicConnection } from "@/lib/admin/http";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await ensureDynamicConnection();
  try {
    await requireCapability("tasks.view", request);
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const timingParam = searchParams.get("timing");
    const timing =
      timingParam === "on_time" || timingParam === "late" || timingParam === "missing"
        ? timingParam
        : undefined;
    const repo = getRepository();
    const report = await repo.getTaskReport(id, {
      status: searchParams.get("status") ?? undefined,
      college: searchParams.get("college") ?? undefined,
      reviewerId: searchParams.get("reviewerId") ?? undefined,
      timing,
    });
    return Response.json(report);
  } catch (error) {
    return jsonError(error);
  }
}
