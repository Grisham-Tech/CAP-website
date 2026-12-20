import { ensureDynamicConnection, jsonError } from "@/lib/admin/http";
import { ApiError, getParticipantSession } from "@/lib/admin/auth";
import { requireActiveParticipant } from "@/lib/admin/participant-access";
import { getParticipantTasks } from "@/lib/admin/store";
import { areMissionsReleased, MISSIONS_RELEASE_DATE_ISO } from "@/lib/missions-release";

export async function GET(request: Request) {
  await ensureDynamicConnection();
  try {
    const session = await getParticipantSession(request);
    if (!session?.participantId) {
      throw new ApiError(401, "UNAUTHORIZED", "Participant authentication required to view missions.");
    }

    await requireActiveParticipant(session.participantId);

    if (!areMissionsReleased()) {
      return Response.json({
        ok: true,
        missionsReleased: false,
        releaseDate: MISSIONS_RELEASE_DATE_ISO,
        tasks: [],
      });
    }

    const tasks = await getParticipantTasks(session.participantId);
    return Response.json({
      ok: true,
      missionsReleased: true,
      releaseDate: MISSIONS_RELEASE_DATE_ISO,
      tasks,
    });
  } catch (error) {
    return jsonError(error);
  }
}
