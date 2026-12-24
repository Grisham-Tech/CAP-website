import { ApiError, requireCapability } from "@/lib/admin/auth";
import { assertSameOrigin, ensureDynamicConnection, jsonError, readBody } from "@/lib/admin/http";
import { checkRateLimit, getClientIp } from "@/lib/admin/rate-limit";
import { grantExtensionSchema, parseStrict } from "@/lib/admin/schemas";
import { grantExtension } from "@/lib/admin/store";
import { getRepository } from "@/lib/repositories";

export async function GET(request: Request) {
  await ensureDynamicConnection();
  try {
    await requireCapability("tasks.view", request);
    const { searchParams } = new URL(request.url);
    const taskId = searchParams.get("taskId") ?? undefined;
    const repo = getRepository();
    const extensions = repo.listExtensions ? await repo.listExtensions(taskId) : [];
    return Response.json({ extensions });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const actor = await requireCapability("extensions.manage", request);

    const clientIp = getClientIp(request);
    const rl = checkRateLimit(`extension:${actor.id}:${clientIp}`, 30, 60 * 1000);
    if (!rl.success) {
      throw new ApiError(429, "RATE_LIMITED", "Too many extension requests. Please wait.");
    }

    const body = await readBody(request);
    const input = parseStrict(grantExtensionSchema, body);

    // Single-participant extension preserves the exact existing response shape.
    if (input.participantId && !input.college && !input.participantIds) {
      const result = await grantExtension(
        {
          taskId: input.taskId,
          participantId: input.participantId,
          newDeadline: input.newDeadline,
          reason: input.reason,
          groupLabel: input.groupLabel ?? undefined,
        },
        actor
      );
      return Response.json(result, { status: 201 });
    }

    // Group extension: expand by college and/or explicit participantIds list.
    const repo = getRepository();
    const targetIds = new Set<string>();
    if (input.participantId) targetIds.add(input.participantId.trim());
    if (input.participantIds) {
      for (const pid of input.participantIds) {
        if (pid.trim()) targetIds.add(pid.trim());
      }
    }
    if (input.college) {
      let page = 1;
      let total = Number.POSITIVE_INFINITY;
      while ((page - 1) * 200 < total) {
        const res = await repo.listParticipants({
          college: input.college,
          status: "Active",
          page,
          pageSize: 200,
        });
        total = res.total;
        if (res.participants.length === 0) break;
        for (const p of res.participants) {
          targetIds.add(p.id);
        }
        page += 1;
        if (page > 100) break;
      }
    }

    if (targetIds.size === 0) {
      throw new ApiError(404, "NOT_FOUND", "No active participants matched the selected group.");
    }

    const effectiveGroupLabel =
      input.groupLabel?.trim() || (input.college ? `college:${input.college}` : "group");

    const results: Array<{ participantId: string; extensionId: string; effectiveDeadline: string }> = [];
    const errors: Array<{ participantId: string; message: string }> = [];
    for (const participantId of targetIds) {
      try {
        const granted = await grantExtension(
          {
            taskId: input.taskId,
            participantId,
            newDeadline: input.newDeadline,
            reason: input.reason,
            groupLabel: effectiveGroupLabel,
          },
          actor
        );
        results.push({
          participantId,
          extensionId: granted.extensionId,
          effectiveDeadline: granted.effectiveDeadline,
        });
      } catch (err) {
        errors.push({
          participantId,
          message: err instanceof Error ? err.message : "Failed to grant extension.",
        });
      }
    }

    return Response.json(
      {
        group: true,
        groupLabel: effectiveGroupLabel,
        totalRequested: targetIds.size,
        grantedCount: results.length,
        skippedCount: errors.length,
        results,
        errors,
      },
      { status: 201 }
    );
  } catch (error) {
    return jsonError(error);
  }
}
