/**
 * GET /api/participant/quizzes/[id]
 *
 * Returns sanitized quiz (no correct answers) for a participant (PRD 6.1 D).
 * POST /api/participant/quizzes/[id]/submit is handled separately.
 */
import { getRepository } from "@/lib/repositories";
import { getParticipantSession } from "@/lib/admin/auth";
import { requireActiveParticipant } from "@/lib/admin/participant-access";
import { jsonError, ensureDynamicConnection } from "@/lib/admin/http";
import { ApiError } from "@/lib/admin/auth";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await ensureDynamicConnection();
  try {
    const session = await getParticipantSession(request);
    if (!session) {
      throw new ApiError(401, "UNAUTHENTICATED", "Sign in is required.");
    }

    await requireActiveParticipant(session.participantId);

    const { id: taskId } = await params;
    const repo = getRepository();

    // startQuiz validates the task is Live, assigned, deadline has not passed, and the
    // participant has not completed it. It persists startedAt server-side and strips answer keys.
    const started = await repo.startQuiz(taskId, session.participantId);
    const { startedAt, expiresAt, ...quiz } = started;

    return Response.json({ quiz, startedAt, expiresAt });
  } catch (error) {
    return jsonError(error);
  }
}
