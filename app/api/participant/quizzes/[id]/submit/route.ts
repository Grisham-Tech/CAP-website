/**
 * POST /api/participant/quizzes/[id]/submit
 *
 * Validates and scores a quiz attempt, writes a submission record (PRD 6.1 D).
 */
import { getRepository } from "@/lib/repositories";
import { getParticipantSession } from "@/lib/admin/auth";
import { requireActiveParticipant } from "@/lib/admin/participant-access";
import { parseStrict, submitQuizSchema } from "@/lib/admin/schemas";
import { jsonError, ensureDynamicConnection, readBody } from "@/lib/admin/http";
import { ApiError } from "@/lib/admin/auth";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await ensureDynamicConnection();
  try {
    const session = await getParticipantSession(request);
    if (!session) {
      throw new ApiError(401, "UNAUTHENTICATED", "Sign in is required.");
    }

    const { id: taskId } = await params;
    const body = await readBody(request);
    const data = parseStrict(submitQuizSchema, { ...body, taskId });

    // Enforce participant can only submit for themselves
    if (data.participantId !== session.participantId) {
      throw new ApiError(403, "FORBIDDEN", "Participants may only submit their own quiz attempts.");
    }

    await requireActiveParticipant(session.participantId);

    const repo = getRepository();

    // submitQuiz enforces task state, assignment, deadline + grace, server-persisted timer,
    // and the single-attempt rule atomically before scoring.
    const result = await repo.submitQuiz({
      taskId: data.taskId,
      participantId: data.participantId,
      answers: data.answers,
      startedAt: data.startedAt,
    });

    return Response.json({
      score: result.score,
      maxPoints: result.maxPoints,
      correctCount: result.correctCount,
      totalQuestions: result.totalQuestions,
      submission: result.submission
        ? {
            id: result.submission.id,
            status: result.submission.rowStatus,
            pointsAwarded: result.submission.pointsAwarded,
            finalPoints: result.submission.finalPoints,
          }
        : null,
    });
  } catch (error) {
    return jsonError(error);
  }
}
