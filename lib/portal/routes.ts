import { isParticipantAccepted } from "@/lib/admin/types";

export const PORTAL_DASHBOARD_PATH = "/portal/dashboard";
export const PORTAL_ACCESS_PATH = "/portal/status";

/**
 * Returns where a signed-in participant should land based on their account status.
 * Active participants go straight to the portal; admin-blocked accounts see the access screen.
 */
export function getParticipantLandingPath(participant: { status?: string | null }): string {
  return isParticipantAccepted(participant) ? PORTAL_DASHBOARD_PATH : PORTAL_ACCESS_PATH;
}
