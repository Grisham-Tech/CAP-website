import { getParticipantScoreBreakdown } from "@/lib/leaderboard";
import { ApiError, getParticipantSession } from "@/lib/admin/auth";
import { requireActiveParticipant } from "@/lib/admin/participant-access";
import { ensureDynamicConnection, jsonError } from "@/lib/admin/http";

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

    await requireActiveParticipant(session.participantId);
    const breakdown = await getParticipantScoreBreakdown(session.participantId);
    return Response.json(breakdown);
  } catch (error) {
    return jsonError(error);
  }
}
