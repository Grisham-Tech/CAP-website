import { ApiError } from "./auth";
import { findParticipant } from "./store";
import { isParticipantAccepted } from "./types";

/**
 * Enforces that only Active/Accepted participants can access portal features.
 */
export function assertParticipantActive(participant: { status?: string | null }): void {
  if (isParticipantAccepted(participant)) return;

  const status = (participant.status || "").toLowerCase();
  if (status.includes("pending")) {
    throw new ApiError(
      403,
      "ACCOUNT_PENDING",
      "Your portal access is currently pending. Please contact the CAP team for assistance."
    );
  }

  throw new ApiError(
    403,
    "ACCOUNT_INACTIVE",
    "Your account is inactive. Please contact the CAP team for assistance."
  );
}

/**
 * Loads the participant by id and ensures they are allowed to access portal features.
 */
export async function requireActiveParticipant(participantId: string) {
  const participant = await findParticipant(participantId);
  if (!participant) {
    throw new ApiError(404, "NOT_FOUND", "Participant was not found.");
  }
  assertParticipantActive(participant);
  return participant;
}
