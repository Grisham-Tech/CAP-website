/**
 * GET /api/admin/audit-logs
 *
 * Super Admin sees all audit log entries; Reviewer sees only their own actions.
 */
import { requireCapability } from "@/lib/admin/auth";
import { ensureDynamicConnection, jsonError } from "@/lib/admin/http";
import { getRepository } from "@/lib/repositories";

function toPositiveInt(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export async function GET(request: Request) {
  await ensureDynamicConnection();
  try {
    const actor = await requireCapability("audit.view", request);
    const { searchParams } = new URL(request.url);
    const repo = getRepository();
    const result = repo.listAuditLogs
      ? await repo.listAuditLogs(
          {
            entity: searchParams.get("entity") ?? undefined,
            action: searchParams.get("action") ?? undefined,
            changedBy: searchParams.get("changedBy") ?? undefined,
            page: toPositiveInt(searchParams.get("page"), 1),
            pageSize: toPositiveInt(searchParams.get("pageSize"), 50),
          },
          actor
        )
      : { logs: [], total: 0, page: 1, pageSize: 50 };

    return Response.json(result);
  } catch (error) {
    return jsonError(error);
  }
}
