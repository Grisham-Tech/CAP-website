-- One-time rollout for removing the initial approval step:
-- accounts that were waiting under the old flow become Active immediately.
-- Pending/Inactive statuses set manually by admins after this migration remain intact.
UPDATE "cap"."participants"
SET "status" = 'Active'
WHERE "status" = 'Pending Approval';
