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

/** A refresh that takes longer counts as failed, so it cannot hold the lock for good. */
export const REFRESH_TIMEOUT_MS = 30_000;

/**
 * Run `fn` while no other tab of this app is refreshing. Backends rotate the
 * token, so of two tabs refreshing at once one is refused. Browsers without
 * navigator.locks run it at once, as before.
 */
export function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? (locks.request('cloistr-token-refresh', fn) as Promise<T>) : fn();
}

/** fetch that rejects after REFRESH_TIMEOUT_MS. */
export async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Refresh timed out'));
    }, REFRESH_TIMEOUT_MS);
  });
  try {
    return await Promise.race([fetch(url, { ...init, signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
