/**
 * Rules for renewing a backend token (used by BackendAuthProvider).
 */

/**
 * Does this answer from the backend mean the session is over?
 *
 * Only a refusal of the session itself does. Anything else (503 while the
 * signer cannot be asked, a gateway's 502/504, 429) says nothing about it.
 * Same rule as cloistr-tasks' refreshOutcome.js.
 */
export const refusesSession = (status: number): boolean => status === 401 || status === 403;

/** Milliseconds until an ISO expiry; negative once past, NaN if unreadable. */
export const msUntil = (expiry: string): number => new Date(expiry).getTime() - Date.now();

export const isExpired = (expiry: string | null): boolean => expiry !== null && msUntil(expiry) <= 0;

const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;

/**
 * Delay before retry number `failures` (1 = first): 5s doubling to 5 minutes,
 * with jitter so an outage does not end in every client asking at once.
 */
export function retryDelay(failures: number): number {
  const full = Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS);
  return full * (0.5 + Math.random() / 2);
}
