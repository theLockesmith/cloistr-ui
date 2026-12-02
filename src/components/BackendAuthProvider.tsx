/**
 * BackendAuthProvider - Authentication for apps with backend JWT tokens
 *
 * Combines Nostr authentication (NIP-07/NIP-46) with JWT token management.
 * Use this for apps that have a backend requiring JWT auth (like cloistr-mail).
 *
 * Flow:
 * 1. User authenticates with Nostr (via collab-common)
 * 2. Signed challenge sent to backend
 * 3. Backend verifies signature, issues JWT token
 * 4. JWT used for all subsequent API calls
 * 5. Token auto-refreshed before expiry
 *
 * Multi-identity / key-switcher:
 * BackendAuthProvider now runs the same useKeySwitcherBootstrap hook that
 * SharedAuthProvider uses.  On load it fetches /api/v1/keys, populates
 * authState.keys, mints the active signer and propagates active-key changes
 * via the .cloistr.xyz cookie so the Header key-switcher works identically
 * in JWT apps.  Switching a key triggers the app's own re-auth (e.g. mail's
 * useActiveKeyReScope) via the normal setActiveKey path.
 *
 * SharedSessionContext / pin:
 * BackendAuthProvider also provides a SharedSessionContext so UserMenu's pin
 * UI works without modification.  The context value mirrors the one emitted
 * by SharedAuthProvider (same shape).
 */

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  type ReactNode,
} from 'react';
import { nip19, type UnsignedEvent, type Event as NostrEvent } from 'nostr-tools';
import { verifyEvent } from 'nostr-tools/pure';
import { getSignerUrl } from '../lib/runtimeConfig.js';
import {
  AuthProvider,
  connectNip07,
  connectNip46,
  isNip07Supported,
  useNostrAuth,
  type SignerInterface,
  type KeyIdentity,
} from '../auth/index.js';
import {
  saveSharedSession,
  clearSharedSession,
  getSharedSession,
  isCloistrDomain,
  renewSession,
  hasSharedSession,
} from '../lib/session.js';
import type { SharedSession } from '../lib/session.js';
import { useKeySwitcherBootstrap } from '../lib/keySwitcher.js';
import { SharedSessionContext, decideRestoreView } from './SharedAuthProvider.js';
import { useSignerSessionHint } from '../lib/useSignerSessionHint.js';
import { planPageLoadRestore } from './authRestorePolicy.js';
import { AuthPendingView, AuthRestoreGate } from './AuthRestoreGate.js';

// ============================================
// Types
// ============================================

export interface BackendAuthConfig {
  /** API base URL (default: '/api') */
  apiBase?: string;
  /** Challenge endpoint path (default: '/auth/challenge') */
  challengeEndpoint?: string;
  /** Verify endpoint path (default: '/auth/verify') */
  verifyEndpoint?: string;
  /** Token refresh endpoint path (default: '/auth/refresh') */
  refreshEndpoint?: string;
  /** Token info endpoint path (default: '/auth/token-info') */
  tokenInfoEndpoint?: string;
  /** Minutes before expiry to refresh token (default: 2) */
  refreshBeforeExpiryMinutes?: number;
  /**
   * Signer origin used for the cross-subdomain SSO probe and key-list bootstrap
   * (default: 'https://signer.cloistr.xyz'). Overridable so self-hosters on
   * their own domain work with no code change.
   */
  signerUrl?: string;
}

export interface BackendUser {
  pubkey: string;
  [key: string]: unknown;
}

export interface BackendAuthState {
  /** Current user info from backend */
  user: BackendUser | null;
  /** Current JWT token */
  token: string | null;
  /** Token expiry timestamp */
  tokenExpiry: string | null;
  /** Whether auth is loading/initializing */
  loading: boolean;
  /** Whether NIP-07 extension is available */
  extensionAvailable: boolean;
  /** Current auth error message */
  authError: string | null;
}

export interface BackendAuthContextValue extends BackendAuthState {
  /** Login with NIP-07 browser extension */
  loginWithExtension: () => Promise<void>;
  /** Login with NIP-46 bunker URL */
  loginWithBunker: (bunkerUrl: string) => Promise<void>;
  /** Logout and clear all auth state */
  logout: () => void;
  /** Check if user is authenticated */
  isAuthenticated: () => boolean;
  /** Get authorization headers for API calls */
  getAuthHeaders: () => Record<string, string>;
  /** Make authenticated API call with auto-refresh */
  apiCall: <T = unknown>(url: string, options?: RequestInit) => Promise<T>;
  /** Format pubkey as npub (truncated) */
  formatPubkey: (pubkey: string) => string;
}

// ============================================
// Context
// ============================================

const BackendAuthContext = createContext<BackendAuthContextValue | null>(null);

/**
 * Hook to access backend auth context
 */
export function useBackendAuth(): BackendAuthContextValue {
  const context = useContext(BackendAuthContext);
  if (!context) {
    throw new Error('useBackendAuth must be used within BackendAuthProvider');
  }
  return context;
}

// ============================================
// Provider Props
// ============================================

export interface BackendAuthProviderProps {
  children: ReactNode;
  /** Backend auth configuration */
  config?: BackendAuthConfig;
}

// ============================================
// Inner Provider (with access to Nostr auth context)
// ============================================

interface InnerProviderProps {
  children: ReactNode;
  config: Required<BackendAuthConfig>;
  /**
   * Ref owned by the outer BackendAuthProvider.  The inner component writes
   * the keySwitcher-derived resolveSigner into it so the outer AuthProvider
   * receives an up-to-date closure without re-mounting.
   */
  resolveSignerRef: React.MutableRefObject<
    ((identity: KeyIdentity) => Promise<SignerInterface>) | undefined
  >;
}

function BackendAuthInner({ children, config, resolveSignerRef }: InnerProviderProps) {

  // State
  const [user, setUser] = useState<BackendUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [tokenExpiry, setTokenExpiry] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [extensionAvailable, setExtensionAvailable] = useState(false);
  // "Your last sign-in here used an extension" — a hint for the login UI, not a
  // trigger. Restore never touches window.nostr; see authRestorePolicy.ts.
  const [offerExtension, setOfferExtension] = useState(false);
  const [restoreSettled, setRestoreSettled] = useState(false);
  const signerHint = useSignerSessionHint(
    config.signerUrl,
    isCloistrDomain() && !hasSharedSession(),
  );
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Cross-subdomain SSO: the @cloistr/auth context exposes the live signer
  // once the key-list bootstrap (via bootstrapKeys below) mints it.
  const { signer: ssoSigner, connectNip07: connectNip07Ctx } = useNostrAuth();
  const ssoBackendExchangeAttempted = useRef(false);

  // Key-switcher bootstrap: populates authState.keys, mints the active signer,
  // syncs the active-key cookie, and handles cross-tab propagation — identical
  // to the behaviour in SharedAuthProvider.  This is the SINGLE source of truth
  // for that logic (shared with SharedAuthProvider via keySwitcher.ts).
  const { resolveSigner, bootstrapKeys, pin, isResolving, setIsResolving } =
    useKeySwitcherBootstrap(config.signerUrl, true);

  // Wire the keySwitcher resolveSigner into the outer AuthProvider ref so that
  // setActiveKey() can mint signers for non-active keys on demand.
  useEffect(() => {
    resolveSignerRef.current = resolveSigner;
  }, [resolveSignerRef, resolveSigner]);

  // ==========================================
  // Utilities
  // ==========================================

  const formatPubkey = useCallback((pubkey: string): string => {
    try {
      const npub = nip19.npubEncode(pubkey);
      return `${npub.slice(0, 8)}...${npub.slice(-4)}`;
    } catch {
      return `${pubkey.slice(0, 8)}...${pubkey.slice(-4)}`;
    }
  }, []);

  const clearAuth = useCallback(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    localStorage.removeItem('access_token');
    localStorage.removeItem('token_expiry');
    localStorage.removeItem('user_pubkey');
    setUser(null);
    setToken(null);
    setTokenExpiry(null);
    setAuthError(null);
    clearSharedSession();
  }, []);

  // ==========================================
  // Token Management
  // ==========================================

  const scheduleTokenRefresh = useCallback((expiryTime: string) => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
    }

    const now = new Date();
    const expiry = new Date(expiryTime);
    const timeUntilExpiry = expiry.getTime() - now.getTime();

    // Refresh before expiry
    const refreshIn = Math.min(
      timeUntilExpiry - config.refreshBeforeExpiryMinutes * 60 * 1000,
      timeUntilExpiry / 2
    );

    if (refreshIn > 0) {
      refreshTimerRef.current = setTimeout(() => {
        refreshToken();
      }, refreshIn);
    }
  }, [config.refreshBeforeExpiryMinutes]);

  const refreshToken = useCallback(async () => {
    try {
      const currentToken = localStorage.getItem('access_token');
      if (!currentToken) {
        clearAuth();
        return;
      }

      const response = await fetch(`${config.apiBase}${config.refreshEndpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${currentToken}`,
        },
      });

      if (!response.ok) {
        clearAuth();
        return;
      }

      const data = await response.json();

      localStorage.setItem('access_token', data.access_token);
      localStorage.setItem('token_expiry', data.expires_at);

      setToken(data.access_token);
      setTokenExpiry(data.expires_at);
      scheduleTokenRefresh(data.expires_at);

      // Auto-renew SSO cookies on token refresh
      renewSession();
    } catch {
      clearAuth();
    }
  }, [config.apiBase, config.refreshEndpoint, clearAuth, scheduleTokenRefresh]);

  const validateToken = useCallback(async (): Promise<boolean> => {
    const storedToken = localStorage.getItem('access_token');
    const storedExpiry = localStorage.getItem('token_expiry');

    if (!storedToken || !storedExpiry) {
      clearAuth();
      return false;
    }

    // Check if token is expired
    const now = new Date();
    const expiry = new Date(storedExpiry);
    if (now >= expiry) {
      clearAuth();
      return false;
    }

    try {
      const response = await fetch(`${config.apiBase}${config.tokenInfoEndpoint}`, {
        headers: {
          Authorization: `Bearer ${storedToken}`,
        },
      });

      if (!response.ok) {
        clearAuth();
        return false;
      }

      const data = await response.json();

      setUser(data.user);
      setToken(storedToken);
      setTokenExpiry(storedExpiry);
      scheduleTokenRefresh(storedExpiry);
      return true;
    } catch {
      clearAuth();
      return false;
    }
  }, [config.apiBase, config.tokenInfoEndpoint, clearAuth, scheduleTokenRefresh]);

  // ==========================================
  // Authentication
  // ==========================================

  const performBackendAuth = useCallback(
    async (signer: SignerInterface) => {
      const pubkey = await signer.getPublicKey();

      // Get challenge from backend
      const challengeResponse = await fetch(`${config.apiBase}${config.challengeEndpoint}`);
      if (!challengeResponse.ok) {
        throw new Error('Failed to get challenge from server');
      }
      const { challenge, nonce } = await challengeResponse.json();

      // Create auth event (NIP-98 style)
      const unsignedEvent: UnsignedEvent = {
        kind: 27235,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['challenge', challenge],
          ['nonce', nonce],
        ],
        content: JSON.stringify({ challenge, nonce }),
        pubkey,
      };

      // Sign event
      const signedEvent: NostrEvent = await signer.signEvent(unsignedEvent);

      // Verify signature locally
      if (!verifyEvent(signedEvent)) {
        throw new Error('Invalid signature');
      }

      // Send to backend for verification
      const verifyResponse = await fetch(`${config.apiBase}${config.verifyEndpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signedEvent }),
      });

      if (!verifyResponse.ok) {
        const error = await verifyResponse.json().catch(() => ({}));
        throw new Error(
          (error as { error?: string }).error || 'Authentication failed',
        );
      }

      const authResult = await verifyResponse.json();

      // Store auth data
      localStorage.setItem('access_token', authResult.access_token);
      localStorage.setItem('token_expiry', authResult.expires_at);
      localStorage.setItem('user_pubkey', authResult.user.pubkey);

      setUser(authResult.user);
      setToken(authResult.access_token);
      setTokenExpiry(authResult.expires_at);
      scheduleTokenRefresh(authResult.expires_at);

      // Save to shared session for SSO
      saveSharedSession({
        method: 'nip07',
        pubkey: authResult.user.pubkey,
      });
    },
    [config.apiBase, config.challengeEndpoint, config.verifyEndpoint, scheduleTokenRefresh]
  );

  const loginWithExtension = useCallback(async () => {
    setLoading(true);
    setAuthError(null);

    try {
      // Use the auth context's connectNip07 so the pubkey lands in authState
      // (keys list, activePubkey, cookie sync) — required for the key-switcher.
      // Then perform the backend JWT exchange directly with a fresh extension signer.
      await connectNip07Ctx();
      const signer = await connectNip07();
      await performBackendAuth(signer);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Login failed';
      setAuthError(message);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [connectNip07Ctx, performBackendAuth]);

  const loginWithBunker = useCallback(
    async (bunkerUrl: string) => {
      setLoading(true);
      setAuthError(null);

      try {
        const signer = await connectNip46({ bunkerUrl });
        await performBackendAuth(signer);

        // Save bunker URL to shared session
        saveSharedSession({
          method: 'nip46',
          pubkey: user?.pubkey || '',
          bunkerUrl,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Bunker login failed';
        setAuthError(message);
        throw error;
      } finally {
        setLoading(false);
      }
    },
    [performBackendAuth, user?.pubkey]
  );

  /**
   * Sign out everywhere, not just here.
   *
   * Clearing local state and the shared .cloistr.xyz cookie is NOT a sign-out.
   * Every app holds its own JWT in its OWN origin's localStorage, and no origin
   * can clear another's. So signing out of mail.cloistr.xyz left the token at
   * signer.cloistr.xyz untouched, and opening the signer showed you still
   * signed in — its initAuth trusts that local token before it ever looks at
   * the shared cookie.
   *
   * The only thing that can revoke a token issued to a different origin is the
   * server. The signer's POST /api/v1/users/session/logout ends this
   * browser's shared session without revoking app consents or touching other
   * devices. "Sign out everywhere" stays in the signer's Settings page.
   *
   * Fire-and-forget on purpose. The local sign-out happens IMMEDIATELY and
   * unconditionally — if the signer is unreachable, the user must still be able
   * to sign out of the app in front of them. A sign-out button that can fail is
   * worse than one whose remote half is best-effort.
   */
  const logout = useCallback(() => {
    const signerUrl = config.signerUrl;
    if (signerUrl) {
      const headers: Record<string, string> = {};
      // Send the bearer token when we have one: the endpoint clears the cookie
      // unconditionally, but only performs server-side session deletion when it
      // can identify the caller.
      const current = token ?? localStorage.getItem('access_token');
      if (current) headers.Authorization = `Bearer ${current}`;

      void fetch(`${signerUrl}/api/v1/users/session/logout`, {
        method: 'POST',
        credentials: 'include',
        headers,
      }).catch(() => {
        // Best-effort by design; local sign-out below already happened.
      });
    }

    clearAuth();
  }, [clearAuth, config.signerUrl, token]);

  const isAuthenticated = useCallback(() => {
    return !!token && !!user;
  }, [token, user]);

  // ==========================================
  // API Call Helper
  // ==========================================

  const getAuthHeaders = useCallback((): Record<string, string> => {
    if (!token) return {};
    return { Authorization: `Bearer ${token}` };
  }, [token]);

  const apiCall = useCallback(
    async <T = unknown>(url: string, options: RequestInit = {}): Promise<T> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(options.headers as Record<string, string>),
        ...getAuthHeaders(),
      };

      let response = await fetch(`${config.apiBase}${url}`, {
        ...options,
        headers,
      });

      // Handle 401/403 - try refresh and retry
      if (response.status === 401 || response.status === 403) {
        const errorData = await response.json().catch(() => ({}));

        if ((errorData as { action?: string }).action === 'login_required') {
          clearAuth();
          throw new Error('Session expired. Please log in again.');
        }

        // Try refresh
        await refreshToken();

        // Retry with new token
        const newHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(options.headers as Record<string, string>),
          ...getAuthHeaders(),
        };

        response = await fetch(`${config.apiBase}${url}`, {
          ...options,
          headers: newHeaders,
        });

        if (!response.ok) {
          clearAuth();
          throw new Error('Session expired. Please log in again.');
        }
      }

      if (!response.ok) {
        const error = await response.json().catch(() => ({ error: 'Request failed' }));
        throw new Error(
          (error as { error?: string; message?: string }).error ||
            (error as { message?: string }).message ||
            'Request failed',
        );
      }

      return response.json();
    },
    [config.apiBase, getAuthHeaders, clearAuth, refreshToken]
  );

  // ==========================================
  // Initialization
  // ==========================================

  useEffect(() => {
    const initAuth = async () => {
      setLoading(true);

      // Check for NIP-07 extension
      setExtensionAvailable(isNip07Supported());

      // Try to validate existing token
      const hasValidToken = await validateToken();

      // NO auto-login through the extension.
      //
      // This branch used to call connectNip07() whenever the sticky
      // `cloistr_auth_method` cookie said nip07 — first, before anything else,
      // and then `return`, which ALSO skipped the signer-session bootstrap
      // below. On a browser that had signed in with an extension once, that
      // made every load open an extension prompt and made the signer session
      // unreachable forever, so dismissing the prompt left no way in at all.
      //
      // window.nostr prompts the moment it is read, and a page load is not user
      // intent. The extension is now offered by the login UI as a button. See
      // authRestorePolicy.ts.
      if (!hasValidToken && isCloistrDomain()) {
        const session = getSharedSession();
        setOfferExtension(
          planPageLoadRestore({
            method: session?.method,
            onCloistrDomain: true,
            nip07Available: isNip07Supported(),
          }).offerExtensionInLoginUi,
        );
      }

      setLoading(false);
    };

    initAuth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validateToken]);

  // Key-list bootstrap: call the shared bootstrapKeys() so authState.keys is
  // populated and the cookie + cross-tab sync is live.  On success the ssoSigner
  // effect below picks up the minted signer and drives the backend JWT exchange.
  // Runs for EVERY session method — see the note in the gate below.
  const bootstrapAttempted = useRef(false);
  useEffect(() => {
    const session = getSharedSession();

    // ALREADY RUNNING: leave the gate alone.
    //
    // This effect re-runs whenever `bootstrapKeys` changes identity. The old
    // code lumped "already attempted" in with the genuine no-restore cases and
    // called setIsResolving(false), which RELEASED THE GATE WHILE THE FIRST
    // BOOTSTRAP WAS STILL IN FLIGHT. The app then rendered logged-out, redirected
    // to /login, and only landed on /inbox once the restore finally resolved.
    //
    // Measured on mail: /login at t=3s, /inbox at t=6s, on an account with a
    // perfectly valid session. Reported as "signing you in securely doesn't
    // work" and as logins not persisting — the session was fine, the gate just
    // let go too early.
    //
    // Releasing here is only correct when no restore will be attempted at all.
    if (bootstrapAttempted.current) return;

    // Deliberately NOT skipped for nip07 sessions any more. Skipping was what
    // made the sticky method cookie a one-way door: the one path that could
    // restore a real signer session was never tried on the browsers that most
    // needed it. bootstrapKeys() returns false harmlessly when there is no
    // signer-session cookie, so the cost of trying is one request.
    if (!planPageLoadRestore({
      method: session?.method,
      onCloistrDomain: isCloistrDomain(),
      nip07Available: false,
    }).attemptSignerSession) {
      setRestoreSettled(true);
      setIsResolving(false);
      return;
    }
    bootstrapAttempted.current = true;

    // Safety cap: bound restoreSettled so the gate cannot hold forever if the
    // bootstrap or backend exchange hangs. Same 30s window as
    // SharedAuthProvider's SSO_SAFETY_CAP_MS. Cleared on any normal resolution.
    const safetyCap = setTimeout(() => {
      setRestoreSettled(true);
      setIsResolving(false);
    }, 30_000);

    bootstrapKeys().then((ok) => {
      if (!ok) { clearTimeout(safetyCap); setRestoreSettled(true); setIsResolving(false); }
      // If ok, the ssoSigner effect fires once the signer is registered and
      // releases isResolving after the backend exchange. safetyCap bounds
      // the whole flow (bootstrap + backend JWT exchange).
    }).catch(() => {
      clearTimeout(safetyCap);
      setRestoreSettled(true);
      setIsResolving(false);
    });

    return () => clearTimeout(safetyCap);
  }, [bootstrapKeys, setIsResolving]);

  // Once bootstrap (or any other path) yields a live signer, exchange it for
  // the backend JWT.
  useEffect(() => {
    if (ssoSigner && !token && !ssoBackendExchangeAttempted.current) {
      ssoBackendExchangeAttempted.current = true;
      performBackendAuth(ssoSigner).catch(() => {
        // Allow a retry on a later signer change (e.g. manual re-attempt).
        ssoBackendExchangeAttempted.current = false;
      }).finally(() => {
        setRestoreSettled(true);
        setIsResolving(false);
      });
    }
  }, [ssoSigner, token, performBackendAuth, setIsResolving]);

  // Settle immediately when the backend already has a valid JWT. Covers the
  // path where bootstrapKeys(true) succeeds but the ssoSigner exchange is
  // skipped because initAuth already validated a stored token.
  useEffect(() => {
    if (token) setRestoreSettled(true);
  }, [token]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  // ==========================================
  // SharedSessionContext value (mirrors SharedAuthProvider)
  // ==========================================

  const pinValue = useMemo(() => ({
    pinnedPubkey: pin.pinnedPubkey,
    setPinnedPubkey: pin.setPinnedPubkey,
    clearPin: pin.clearPin,
  }), [pin.pinnedPubkey, pin.setPinnedPubkey, pin.clearPin]);

  const sharedSessionValue = useMemo(() => ({
    hasSharedSession: hasSharedSession(),
    getSharedSession: (): SharedSession | null => getSharedSession(),
    isCloistrDomain: isCloistrDomain(),
    isResolving,
    restoreSettled,
    // This provider has no signer bootstrap of its own; it is never the source
    // of an unreachable-signer state.
    signerUnreachable: false,
    retrySignerConnect: async () => false,
    offerExtension,
    pin: pinValue,
  }), [isResolving, restoreSettled, pinValue, offerExtension]);

  // ==========================================
  // Context Value
  // ==========================================

  const value = useMemo<BackendAuthContextValue>(
    () => ({
      user,
      token,
      tokenExpiry,
      loading,
      extensionAvailable,
      authError,
      loginWithExtension,
      loginWithBunker,
      logout,
      isAuthenticated,
      getAuthHeaders,
      apiCall,
      formatPubkey,
    }),
    [
      user,
      token,
      tokenExpiry,
      loading,
      extensionAvailable,
      authError,
      loginWithExtension,
      loginWithBunker,
      logout,
      isAuthenticated,
      getAuthHeaders,
      apiCall,
      formatPubkey,
    ]
  );

  // Gate the app behind the SAME "Signing you in securely" view SharedAuthProvider
  // uses. Added 2026-08-17.
  //
  // This provider previously rendered `children` straight through with no gate,
  // so every backend-auth app invented its own placeholder — cloistr-email showed
  // a bare "Loading...". Reported on mail.cloistr.xyz: the silent SSO ran on page
  // load, failed, and the user saw neither the fleet's gate nor any explanation,
  // making mail look like a different product with a different sign-in.
  //
  // Condition mirrors SharedAuthProvider's `restoringSession`: only gate while
  // the on-load restore is genuinely in flight, only when logged out, and only
  // on a cloistr.xyz domain (elsewhere there is no shared session to restore, so
  // gating would just stall the app behind a spinner that can never resolve).
  const restoreView = decideRestoreView({
    restoreSettled,
    hasSharedSession: hasSharedSession(),
    isCloistrDomain: isCloistrDomain(),
    signerHint,
  });

  return (
    <SharedSessionContext.Provider value={sharedSessionValue}>
      <BackendAuthContext.Provider value={value}>
        {restoreView === 'pending' ? (
          <AuthPendingView />
        ) : restoreView === 'gate' ? (
          <AuthRestoreGate />
        ) : (
          children
        )}
      </BackendAuthContext.Provider>
    </SharedSessionContext.Provider>
  );
}

// ============================================
// Main Provider
// ============================================

// signerUrl is deliberately NOT here: it comes from the runtime config, which
// fails closed (throws) when absent. Read at module load, that made merely
// importing @cloistr/ui throw anywhere without a config, including every
// consuming app's unit tests. It is read when the provider renders instead.
const DEFAULT_CONFIG: Omit<Required<BackendAuthConfig>, 'signerUrl'> = {
  apiBase: '/api',
  challengeEndpoint: '/auth/challenge',
  verifyEndpoint: '/auth/verify',
  refreshEndpoint: '/auth/refresh',
  tokenInfoEndpoint: '/auth/token-info',
  refreshBeforeExpiryMinutes: 2,
};

/**
 * BackendAuthProvider - Authentication for apps with backend JWT tokens
 *
 * @example
 * ```tsx
 * function App() {
 *   return (
 *     <BackendAuthProvider config={{ apiBase: '/api' }}>
 *       <YourApp />
 *     </BackendAuthProvider>
 *   );
 * }
 *
 * function YourComponent() {
 *   const { user, loginWithExtension, apiCall, isAuthenticated } = useBackendAuth();
 *
 *   const fetchData = async () => {
 *     const data = await apiCall('/tasks');
 *     console.log(data);
 *   };
 *
 *   if (!isAuthenticated()) {
 *     return <button onClick={loginWithExtension}>Login</button>;
 *   }
 *
 *   return <div>Welcome, {user?.pubkey}</div>;
 * }
 * ```
 */
export function BackendAuthProvider({ children, config }: BackendAuthProviderProps) {
  const mergedConfig: Required<BackendAuthConfig> = {
    ...DEFAULT_CONFIG,
    ...config,
    signerUrl: config?.signerUrl || getSignerUrl(),
  };

  // Hoist resolveSigner into a stable ref so AuthProvider receives a stable
  // function reference while BackendAuthInner's closure stays up-to-date.
  // Mirrors the identical pattern in SharedAuthProvider.
  const resolveSignerRef = useRef<
    ((identity: KeyIdentity) => Promise<SignerInterface>) | undefined
  >(undefined);

  const resolveSignerProp = useCallback(
    (identity: KeyIdentity): Promise<SignerInterface> => {
      if (!resolveSignerRef.current) {
        return Promise.reject(new Error('resolveSigner not yet initialized'));
      }
      return resolveSignerRef.current(identity);
    },
    [],
  );

  return (
    <AuthProvider autoRestore={false} resolveSigner={resolveSignerProp}>
      <BackendAuthInner
        config={mergedConfig}
        resolveSignerRef={resolveSignerRef}
      >
        {children}
      </BackendAuthInner>
    </AuthProvider>
  );
}
