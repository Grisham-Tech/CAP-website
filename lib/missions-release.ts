/**
 * Shared release gate for participant missions / tasks on the CAP portal.
 *
 * Missions remain hidden until 1 January 2027 at 00:00:00 IST (Asia/Kolkata),
 * after which both the API route and dashboard UI automatically switch to
 * displaying all assigned tasks without requiring another deploy.
 */
export const MISSIONS_RELEASE_DATE_ISO = "2027-01-01T00:00:00+05:30";
export const MISSIONS_RELEASE_LABEL = "1 January 2027";
export const MISSIONS_RELEASE_TIMESTAMP_MS = Date.parse(MISSIONS_RELEASE_DATE_ISO);

export function areMissionsReleased(now: number = Date.now()): boolean {
  return now >= MISSIONS_RELEASE_TIMESTAMP_MS;
}
