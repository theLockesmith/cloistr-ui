/**
 * Cross-subdomain session management for Cloistr
 *
 * Uses cookies scoped to the deployment's domain to share auth state across all
 * services. The domain is read from the container runtime config so the same
 * image works in production (.cloistr.xyz) and staging (.staging.cloistr.xyz).
 */

import type { AuthMethod } from '@cloistr/auth';
import { getCookieDomain, isCloistrHostname, getEnvironment } from './runtimeConfig.js';

export interface SharedSession {
  method: AuthMethod;
  pubkey: string;
  bunkerUrl?: string; // Only for NIP-46
}

/**
 * Session TTL options in seconds
 */
export const SESSION_TTL_OPTIONS = {
  '1d': 60 * 60 * 24,           // 1 day
  '7d': 60 * 60 * 24 * 7,       // 7 days
  '30d': 60 * 60 * 24 * 30,     // 30 days
  'never': 60 * 60 * 24 * 400,  // 400 days (browser max)
} as const;

export type SessionTTL = keyof typeof SESSION_TTL_OPTIONS;

export const SESSION_TTL_LABELS: Record<SessionTTL, string> = {
  '1d': '1 day',
  '7d': '7 days',
  '30d': '30 days',
  'never': 'Does not expire',
};

const DEFAULT_TTL: SessionTTL = '30d';

/**
 * Cookie keys, environment-aware. Production keeps the original names;
 * other environments (staging) insert the environment after 'cloistr_' so
 * a browser on *.staging.cloistr.xyz never reads production session cookies
 * that leak in via the parent .cloistr.xyz domain scope.
 */
function getCookieKeys() {
  const env = getEnvironment();
  const prefix = env === 'production' ? 'cloistr' : `cloistr_${env}`;
  return {
    METHOD: `${prefix}_auth_method`,
    PUBKEY: `${prefix}_auth_pubkey`,
    BUNKER: `${prefix}_auth_bunker`,
    TTL: `${prefix}_session_ttl`,
    ACTIVE_PUBKEY: `${prefix}_auth_active_pubkey`,
    SIGNED_OUT: `${prefix}_signed_out`,
  };
}

/**
 * Get current TTL preference or default
 */
export function getSessionTTL(): SessionTTL {
  const stored = getCookie(getCookieKeys().TTL);
  if (stored && stored in SESSION_TTL_OPTIONS) {
    return stored as SessionTTL;
  }
  return DEFAULT_TTL;
}

/**
 * Set session TTL preference
 */
export function setSessionTTL(ttl: SessionTTL): void {
  if (!isBrowser()) return;
  const maxAge = SESSION_TTL_OPTIONS[ttl];
  document.cookie = buildCookieWithMaxAge(getCookieKeys().TTL, ttl, maxAge);

  // Refresh other session cookies with new TTL
  const session = getSharedSession();
  if (session) {
    saveSharedSession(session);
  }
}

/**
 * Get cookie configuration with current TTL
 */
function getCookieConfig() {
  const ttl = getSessionTTL();
  return {
    domain: getCookieDomain(),
    path: '/',
    maxAge: SESSION_TTL_OPTIONS[ttl],
    secure: true,
    sameSite: 'lax' as const,
  };
}

/**
 * Check if running in browser
 */
function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

/**
 * Check if running on a cloistr.xyz domain (any environment).
 */
export function isCloistrDomain(): boolean {
  if (!isBrowser()) return false;
  return isCloistrHostname();
}

/**
 * Build cookie string with specific maxAge
 */
function buildCookieWithMaxAge(name: string, value: string, maxAge: number): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];

  const domain = getCookieDomain();
  if (domain) {
    parts.push(`domain=${domain}`);
  }

  parts.push('path=/');
  parts.push(`max-age=${maxAge}`);
  parts.push('secure');
  parts.push('samesite=lax');

  return parts.join('; ');
}

/**
 * Build cookie string with user's TTL preference
 */
function buildCookie(name: string, value: string): string {
  const config = getCookieConfig();
  return buildCookieWithMaxAge(name, value, config.maxAge);
}

/**
 * Get a cookie value by name
 */
function getCookie(name: string): string | null {
  if (!isBrowser()) return null;

  const cookies = document.cookie.split(';');
  for (const cookie of cookies) {
    const [key, ...valueParts] = cookie.trim().split('=');
    if (key === name) {
      return decodeURIComponent(valueParts.join('='));
    }
  }
  return null;
}

/**
 * Set a cookie with user's TTL preference
 */
function setCookie(name: string, value: string): void {
  if (!isBrowser()) return;
  document.cookie = buildCookie(name, value);
}

/**
 * Delete a cookie
 */
function deleteCookie(name: string): void {
  if (!isBrowser()) return;

  // Delete with domain (for cloistr.xyz / staging.cloistr.xyz)
  const domain = getCookieDomain();
  if (domain) {
    document.cookie = `${name}=; domain=${domain}; path=/; max-age=0`;
  }
  // Also delete without domain (for local dev)
  document.cookie = `${name}=; path=/; max-age=0`;
}

/**
 * Save session to cross-domain cookies
 */
export function saveSharedSession(session: SharedSession): void {
  setCookie(getCookieKeys().METHOD, session.method);
  setCookie(getCookieKeys().PUBKEY, session.pubkey);

  if (session.method === 'nip46' && session.bunkerUrl) {
    setCookie(getCookieKeys().BUNKER, session.bunkerUrl);
  } else {
    deleteCookie(getCookieKeys().BUNKER);
  }
}

/**
 * Get shared session from cookies
 */
export function getSharedSession(): SharedSession | null {
  const method = getCookie(getCookieKeys().METHOD) as AuthMethod | null;
  const pubkey = getCookie(getCookieKeys().PUBKEY);

  if (!method || !pubkey) {
    return null;
  }

  const session: SharedSession = { method, pubkey };

  if (method === 'nip46') {
    const bunkerUrl = getCookie(getCookieKeys().BUNKER);
    if (bunkerUrl) {
      session.bunkerUrl = bunkerUrl;
    }
  }

  return session;
}

/**
 * Check if a shared session exists
 */
export function hasSharedSession(): boolean {
  return getSharedSession() !== null;
}

/**
 * Get the active pubkey cookie (cross-tab key-switcher coordination).
 * Returns null if the cookie is absent.
 */
export function getActivePubkeyCookie(): string | null {
  return getCookie(getCookieKeys().ACTIVE_PUBKEY);
}

/**
 * Persist the active pubkey to a cross-domain cookie so all *.cloistr.xyz tabs
 * reflect the switch without a page reload. Same domain/attrs as the rest of the
 * session cookies.
 */
export function setActivePubkeyCookie(pubkey: string): void {
  setCookie(getCookieKeys().ACTIVE_PUBKEY, pubkey);
}

/**
 * Clear shared session cookies
 */
export function clearSharedSession(): void {
  deleteCookie(getCookieKeys().METHOD);
  deleteCookie(getCookieKeys().PUBKEY);
  deleteCookie(getCookieKeys().BUNKER);
  deleteCookie(getCookieKeys().TTL);
  deleteCookie(getCookieKeys().ACTIVE_PUBKEY);
}

/**
 * The user signed out in this browser and the signer has not confirmed it, so
 * its own session may still be alive. While this is set, no app may restore a
 * session by itself. See lib/signOut.ts, which owns setting and clearing it.
 *
 * IF THIS BEHAVIOUR IS EVER ROLLED BACK AND RELEASED AGAIN, RENAME THE COOKIE in
 * getCookieKeys. Browsers keep it for up to 400 days, and older versions never
 * clear it. A page on the new version would then sign out signer sessions that
 * began while the old version was live. A script-set cookie on the parent
 * domain cannot be cleared from the server, so a new name is the only reset.
 */
export function markSignedOut(): void {
  if (!isBrowser()) return;
  // As long as a browser allows: it must outlive the signer's session.
  document.cookie = buildCookieWithMaxAge(getCookieKeys().SIGNED_OUT, '1', SESSION_TTL_OPTIONS.never);
}

export function isSignedOut(): boolean {
  return getCookie(getCookieKeys().SIGNED_OUT) !== null;
}

export function clearSignedOut(): void {
  deleteCookie(getCookieKeys().SIGNED_OUT);
}

/**
 * Renew session cookies with fresh TTL
 * Call this on token refresh for auto-renewal
 */
export function renewSession(): void {
  const session = getSharedSession();
  if (session) {
    saveSharedSession(session);
  }
}

/**
 * Sync local auth state to shared session
 * Call this after successful login
 */
export function syncToSharedSession(
  method: AuthMethod,
  pubkey: string,
  bunkerUrl?: string
): void {
  saveSharedSession({
    method,
    pubkey,
    bunkerUrl: method === 'nip46' ? bunkerUrl : undefined,
  });
}
