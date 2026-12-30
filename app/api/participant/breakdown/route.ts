import { ApiError, getParticipantSession } from "@/lib/admin/auth";
import { requireActiveParticipant } from "@/lib/admin/participant-access";
import { ensureDynamicConnection, jsonError } from "@/lib/admin/http";
import { getRepository } from "@/lib/repositories";
import type { ParticipantScoreBreakdown, TaskScoreBreakdown } from "@/lib/leaderboard/types";

function deriveTier(
  rank: number | null,
  totalParticipants: number
): ParticipantScoreBreakdown["tier"] {
  if (!rank || rank <= 0 || totalParticipants <= 0) return "recruit";
  const pct = (rank / totalParticipants) * 100;
  if (pct <= 5) return "legend";
  if (pct <= 20) return "avenger";
  if (pct <= 50) return "defender";
  return "recruit";
}

export async function GET(request: Request) {
  await ensureDynamicConnection();
  try {
    const session = await getParticipantSession(request);
    if (!session) {
      throw new ApiError(401, "UNAUTHENTICATED", "Sign in is required.");
    }

    const { searchParams } = new URL(request.url);
    const participantId = searchParams.get("participantId");
    if (!participantId) {
      throw new ApiError(400, "VALIDATION_ERROR", "participantId query parameter is required.");
    }
    if (participantId !== session.participantId) {
      throw new ApiError(403, "FORBIDDEN", "Participants can only read their own score breakdown.");
    }

    const participant = await requireActiveParticipant(session.participantId);

    const repo = getRepository();
    const [taskViews, leaderboard] = await Promise.all([
      repo.getParticipantTasks(session.participantId),
      repo.getLeaderboard({ publicView: true }),
    ]);

    const isFrozen = leaderboard.state.status === "frozen" || leaderboard.state.status === "final";
    const frozenEntry = isFrozen
      ? leaderboard.entries.find((e) => e.participantId === participant.id)
      : undefined;

    const effectiveRank = frozenEntry ? frozenEntry.rank : participant.rank || null;
    const effectiveTotalPoints = frozenEntry ? frozenEntry.totalPoints : participant.totalPoints;

    const tasks: TaskScoreBreakdown[] = taskViews
      .filter((tv) => tv.submission !== null || tv.quizAttempt?.completed)
      .map((tv) => {
        const sub = tv.submission;
        const quiz = tv.quizAttempt;
        const penaltyApplied = sub?.penaltyApplied ?? 0;
        const penaltyPct = tv.timing.penaltyPercent;
        const penaltyCalculation =
          penaltyApplied > 0
            ? `-${penaltyApplied} (${penaltyPct}% of ${tv.task.maxPoints})`
            : "0 (on time / within grace)";
        const quizPts = tv.task.type === "both" ? (quiz?.score ?? 0) : 0;
        const finalPoints =
          tv.task.type === "both"
            ? quizPts + (sub?.finalPoints ?? 0)
            : (sub?.finalPoints ?? quiz?.score ?? 0);

        return {
          taskId: tv.task.id,
          taskTitle: tv.task.title,
          maxPoints: tv.task.type === "both" ? tv.task.maxPoints + (quiz?.maxQuizPoints ?? 0) : tv.task.maxPoints,
          pointsAwarded: sub?.pointsAwarded ?? quiz?.score ?? null,
          lateDays: tv.timing.isLate && penaltyPct > 0 && tv.task.penaltyRate > 0
            ? Math.ceil(penaltyPct / tv.task.penaltyRate)
            : 0,
          penaltyReason: tv.timing.label,
          penaltyApplied,
          penaltyCalculation,
          finalPoints,
          reviewStatus: sub?.status ?? (quiz?.completed ? "approved" : "missing"),
          feedback: sub?.reviewerFeedback ?? null,
          driveLink: sub?.driveLink ?? null,
          submittedAt: sub?.submittedAt ?? quiz?.submittedAt ?? null,
        };
      });

    const breakdown: ParticipantScoreBreakdown = {
      participantId: participant.id,
      displayName: participant.name,
      totalPoints: effectiveTotalPoints,
      rank: effectiveRank,
      tier: deriveTier(effectiveRank, leaderboard.totalParticipants),
      isLeaderboardFrozen: isFrozen,
      frozenRank: frozenEntry ? frozenEntry.rank : null,
      tasks,
    };

    return Response.json(breakdown);
  } catch (error) {
    return jsonError(error);
  }
}
