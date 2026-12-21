/** What /cloud/callback tells the admin page in ?cloud=: linked, not linked,
 * or refused because the lab account is not the admin's own. */
export const CLOUD_RETURNS = ["open", "failed", "other"] as const;
export type CloudReturn = (typeof CLOUD_RETURNS)[number];

export const cloudReturn = (value: unknown): CloudReturn | null =>
  CLOUD_RETURNS.find((r) => r === value) ?? null;
