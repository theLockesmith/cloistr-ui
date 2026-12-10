/**
 * Ending this browser's session at the signer, when the signer may not answer.
 *
 * The signer's session cookie is HttpOnly: only the signer can remove it. If it
 * hangs or fails, the cookie survives and every Cloistr app would silently sign
 * the user back in on the next page load. So before asking, a "signed out"
 * cookie is set beside the shared session cookies. While it is there no app
 * restores a session by itself, and every page load asks the signer again.
 *
 * It goes in two cases only: the signer confirms the old session is gone, or a
 * sign-in has replaced that session (password, passkey, Lightning). Signing in
 * with an extension or a bunker does neither.
 */
import { clearSharedSession, clearSignedOut, isSignedOut, markSignedOut } from './session.js';

/** How long a sign-out waits for the signer. The request itself carries on. */
export const SIGN_OUT_LIMIT_MS = 5_000;

const NOTICE_ID = 'cloistr-signout-notice';
/** Keeps the notice across the navigation many apps do on sign-out. */
const NOTICE_KEY = 'cloistr:signout:notice';

const pending = new Set<AbortController>();
let endedByCaller = false;
let signOuts = 0;
let signIns = 0;
let retrying: Promise<boolean> | null = null;
const signOutListeners = new Set<() => void>();

/** How often the user has signed out on this page. */
export const signOutCount = (): number => signOuts;

/** Call `fn` the moment the user signs out. Returns the unsubscribe function. */
export function onSignOut(fn: () => void): () => void {
  signOutListeners.add(fn);
  return () => { signOutListeners.delete(fn); };
}

/** Storage can be blocked, and cookie names need a config. Neither may stop a sign-out. */
function quietly<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function hideNotice(): void {
  quietly(() => sessionStorage.removeItem(NOTICE_KEY));
  if (typeof document !== 'undefined') document.getElementById(NOTICE_ID)?.remove();
}

/**
 * Tell the user what is not known. Built outside React, because signing out
 * unmounts the menu that was clicked and often the whole page.
 */
function showNotice(signerUrl: string): void {
  quietly(() => sessionStorage.setItem(NOTICE_KEY, signerUrl));
  if (typeof document === 'undefined' || !document.body || document.getElementById(NOTICE_ID)) return;

  const notice = document.createElement('div');
  notice.id = NOTICE_ID;
  notice.className = 'cloistr-signout-notice';
  notice.setAttribute('role', 'alert');

  const text = document.createElement('p');
  text.textContent =
    'You are signed out of this app, but the sign-in service did not confirm it. ' +
    'Other apps or devices may still be signed in.';

  const button = (label: string, onClick: (b: HTMLButtonElement) => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cloistr-btn cloistr-btn-secondary';
    b.textContent = label;
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  notice.append(
    text,
    button('Try again', (b) => {
      b.disabled = true;
      void endSignerSession(signerUrl).finally(() => { b.disabled = false; });
    }),
    button('Dismiss', hideNotice),
  );
  document.body.appendChild(notice);
}

/** Show the notice again after a page load, until it is dismissed or settled. */
export function resumeSignOutNotice(): void {
  const signerUrl = quietly(() => sessionStorage.getItem(NOTICE_KEY));
  if (!signerUrl) return;
  if (quietly(isSignedOut)) showNotice(signerUrl);
  else hideNotice();
}

/** True while the signer has not confirmed a sign-out in this browser. */
export const signOutUnconfirmed = (): boolean => quietly(isSignedOut) ?? false;

/**
 * Send the sign-out. Touches nothing of whoever is signed in now. No app token
 * is sent: the signer knows the session by its own cookie, and would look at an
 * Authorization header first.
 */
async function askSigner(signerUrl: string, controller: AbortController): Promise<boolean> {
  pending.add(controller);
  try {
    const res = await fetch(`${signerUrl}/api/v1/users/session/logout`, {
      method: 'POST',
      credentials: 'include',
      // Let it finish if the page closes.
      keepalive: true,
      signal: controller.signal,
    });
    if (!res.ok || controller.signal.aborted) return false;
    quietly(clearSignedOut);
    hideNotice();
    return true;
  } catch {
    return false;
  } finally {
    pending.delete(controller);
  }
}

/**
 * Ask the signer to end this browser's session. Resolves within
 * SIGN_OUT_LIMIT_MS and never rejects: true if the signer confirmed. Otherwise
 * the user has been told, and a confirmation that still arrives is honoured.
 * The caller signs out locally whatever the answer.
 */
export async function endSignerSession(signerUrl: string): Promise<boolean> {
  signOuts += 1;
  const signInsBefore = signIns;
  quietly(markSignedOut);
  quietly(clearSharedSession);
  for (const fn of signOutListeners) quietly(fn);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), SIGN_OUT_LIMIT_MS);
  });
  // Not cancelled at the limit: a slow signer may still do it.
  const confirmed = await Promise.race([askSigner(signerUrl, new AbortController()), limit]);
  clearTimeout(timer);
  // After a newer sign-in the notice no longer applies.
  if (!confirmed && signIns === signInsBefore) showNotice(signerUrl);
  return confirmed;
}

/**
 * Ask again about a sign-out the signer never confirmed. Silent, and leaves the
 * current user alone. True if nothing is left unconfirmed. Given up at the
 * limit, so it cannot answer long after, over a newer sign-in in another tab.
 */
export function retrySignOut(signerUrl: string): Promise<boolean> {
  if (!signOutUnconfirmed()) return Promise.resolve(true);
  if (retrying) return retrying;
  quietly(markSignedOut); // some browsers drop script-set cookies after a week
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SIGN_OUT_LIMIT_MS);
  // A signer that ignores the abort must not hold the caller either.
  const aborted = new Promise<false>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(false));
  });
  retrying = Promise.race([askSigner(signerUrl, controller), aborted]).finally(() => {
    clearTimeout(timer);
    retrying = null;
  });
  return retrying;
}

/**
 * Credentials are about to be sent to the signer. Drop any sign-out still
 * waiting: a late answer would remove the NEW session's cookie.
 */
export function dropPendingSignOuts(): void {
  for (const controller of pending) controller.abort();
  pending.clear();
}

/** The signer accepted credentials: its old session in this browser is replaced. */
export function signerSessionReplaced(): void {
  signIns += 1;
  dropPendingSignOuts();
  quietly(clearSignedOut);
  hideNotice();
}

/**
 * A sign-in that does not use the signer's session: an extension or a bunker. An
 * unconfirmed sign-out stays unconfirmed, so ask the signer again.
 */
export function signedInWithoutSignerSession(signerUrl: string): void {
  signIns += 1;
  hideNotice();
  void retrySignOut(signerUrl);
}

/**
 * Run an app's own sign-out after endSignerSession, so that a provider's
 * logout() called from it does not ask the signer a second time.
 */
export function runLocalSignOut(signOut: () => unknown): void {
  endedByCaller = true;
  try {
    signOut();
  } finally {
    endedByCaller = false;
  }
}

export const signerAlreadyAsked = (): boolean => endedByCaller;
