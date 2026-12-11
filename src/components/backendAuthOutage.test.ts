/**
 * A server outage must not sign anyone out.
 *
 * Bug: BackendAuthProvider cleared the token AND the shared Cloistr session on
 * any failed refresh (503, 429, dropped connection), so a short outage of one
 * app's backend signed people out of every app. Only 401 and 403 say the
 * session itself is over.
 *
 * The real provider is mounted; only the signer side and cookies are mocked.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement as h, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PK = 'ab'.repeat(32);
const MIN = 60_000;

const m = vi.hoisted(() => ({
  clearShared: vi.fn(),
  saveShared: vi.fn(),
  nostr: { signer: null as unknown, authState: { method: 'nip46' }, connectNip07: () => Promise.resolve(), disconnect: () => Promise.resolve() },
  keys: {
    resolveSigner: () => Promise.reject(new Error('unused')),
    bootstrapKeys: () => Promise.resolve(false),
    pin: { pinnedPubkey: null, setPinnedPubkey: () => {}, clearPin: () => {} },
    isResolving: false,
    setIsResolving: () => {},
  },
}));

vi.mock('../auth/index.js', () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useNostrAuth: () => m.nostr,
  isNip07Supported: () => false,
  connectNip07: vi.fn(),
  connectNip46: vi.fn(),
}));
vi.mock('./SharedAuthProvider.js', async () => {
  const { createContext } = await import('react');
  return { SharedSessionContext: createContext(null), decideRestoreView: () => 'children' };
});
vi.mock('../lib/useSignerSessionHint.js', () => ({ useSignerSessionHint: () => 'none' }));
vi.mock('../lib/keySwitcher.js', () => ({ useKeySwitcherBootstrap: () => m.keys }));
vi.mock('../lib/session.js', () => ({
  saveSharedSession: m.saveShared,
  clearSharedSession: m.clearShared,
  getSharedSession: () => null,
  isCloistrDomain: () => false,
  renewSession: () => {},
  hasSharedSession: () => false,
  isSignedOut: () => false,
  markSignedOut: () => {},
  clearSignedOut: () => {},
}));
vi.mock('nostr-tools/pure', () => ({ verifyEvent: () => true }));

import { BackendAuthProvider, useBackendAuth, type BackendAuthContextValue } from './BackendAuthProvider.js';

type Reply = () => Promise<Response>;
const reply = (status: number, body: unknown = {}): Reply =>
  () => Promise.resolve(new Response(JSON.stringify(body), { status }));
const offline: Reply = () => Promise.reject(new TypeError('Failed to fetch'));
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const renewed = (token = 'T2', ms = 60 * MIN): Reply =>
  () => reply(200, { access_token: token, expires_at: iso(ms) })();
/** A reply the test releases later. */
function held() {
  let release!: (r: Reply) => void;
  const answer = new Promise<Response>((res, rej) => { release = (r) => { r().then(res, rej); }; });
  return { reply: (() => answer) as Reply, release };
}

let container: HTMLDivElement;
let root: Root;
let ctx: BackendAuthContextValue;
let routes: Record<string, Reply>;
let calls: Array<{ path: string; auth?: string }>;

const count = (path: string) => calls.filter((c) => c.path === path).length;
const stored = () => localStorage.getItem('access_token');
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function Probe() {
  ctx = useBackendAuth();
  return null;
}
const render = () => act(async () => {
  root.render(h(BackendAuthProvider, { config: { signerUrl: 'https://signer.test' }, children: h(Probe) }));
  await vi.advanceTimersByTimeAsync(0);
});

/** Mounted and signed in with a token that has `life` left. */
async function signedIn(life = 60 * MIN) {
  localStorage.setItem('access_token', 'T1');
  localStorage.setItem('token_expiry', iso(life));
  localStorage.setItem('user_pubkey', PK);
  await render();
  expect(ctx.isAuthenticated()).toBe(true);
  expect(m.clearShared).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  m.clearShared.mockClear();
  m.saveShared.mockClear();
  m.nostr = { ...m.nostr, signer: null, authState: { method: 'nip46' } };
  calls = [];
  routes = { '/api/auth/token-info': reply(200, { user: { pubkey: PK } }), '/api/auth/refresh': renewed() };
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    calls.push({ path: url, auth: (init?.headers as Record<string, string>)?.Authorization });
    return (routes[url] ?? reply(200))();
  });
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const OUTAGES: Array<[string, Reply]> = [
  ['503', reply(503)],
  ['500', reply(500)],
  ['429', reply(429)],
  ['404', reply(404)],
  ['a network error', offline],
  ['a 200 that is not a token', () => Promise.resolve(new Response('<html>', { status: 200 }))],
];

describe('scheduled refresh', () => {
  it.each(OUTAGES)('%s keeps the token and the shared session, then recovers', async (_, outage) => {
    await signedIn();
    routes['/api/auth/refresh'] = outage;
    await advance(31 * MIN);
    expect(count('/api/auth/refresh')).toBeGreaterThan(1);
    expect(ctx.isAuthenticated()).toBe(true);
    expect(stored()).toBe('T1');
    expect(m.clearShared).not.toHaveBeenCalled();

    routes['/api/auth/refresh'] = renewed();
    await advance(5 * MIN);
    expect(ctx.token).toBe('T2');
    expect(stored()).toBe('T2');
    expect(ctx.isAuthenticated()).toBe(true);
  });

  it.each([401, 403])('%i still signs out, and stops refreshing', async (status) => {
    await signedIn();
    routes['/api/auth/refresh'] = reply(status);
    await advance(30 * MIN);
    expect(ctx.isAuthenticated()).toBe(false);
    expect(stored()).toBeNull();
    expect(m.clearShared).toHaveBeenCalled();
    await advance(120 * MIN);
    expect(count('/api/auth/refresh')).toBe(1);
  });

  it('a refusal after retries still signs out', async () => {
    await signedIn();
    routes['/api/auth/refresh'] = reply(503);
    await advance(30 * MIN);
    routes['/api/auth/refresh'] = reply(401);
    await advance(MIN);
    expect(ctx.isAuthenticated()).toBe(false);
    expect(m.clearShared).toHaveBeenCalled();
  });

  it('retries back off', async () => {
    await signedIn(600 * MIN);
    routes['/api/auth/refresh'] = reply(503);
    await advance(300 * MIN);
    await advance(MIN);
    const firstMinute = count('/api/auth/refresh');
    expect(firstMinute).toBeLessThanOrEqual(7);
    await advance(60 * MIN);
    expect(count('/api/auth/refresh') - firstMinute).toBeLessThanOrEqual(30);
    expect(count('/api/auth/refresh') - firstMinute).toBeGreaterThanOrEqual(10);
  });
});

describe('the token expires while retries still fail', () => {
  it('is not used as valid, but the session is kept and recovers', async () => {
    await signedIn(10 * MIN);
    routes['/api/auth/refresh'] = reply(503);
    await advance(11 * MIN);
    expect(ctx.isAuthenticated()).toBe(false);
    expect(ctx.token).toBeNull();
    expect(ctx.getAuthHeaders()).toEqual({});
    expect(stored()).toBe('T1');
    expect(m.clearShared).not.toHaveBeenCalled();

    routes['/api/auth/refresh'] = renewed();
    await advance(6 * MIN);
    expect(ctx.isAuthenticated()).toBe(true);
    expect(ctx.user?.pubkey).toBe(PK);
    expect(ctx.token).toBe('T2');
  });

  it('a server that will not renew an expired token drops it, not the shared session', async () => {
    await signedIn(10 * MIN);
    routes['/api/auth/refresh'] = reply(503);
    await advance(11 * MIN);
    routes['/api/auth/refresh'] = reply(401);
    await advance(6 * MIN);
    expect(stored()).toBeNull();
    expect(ctx.isAuthenticated()).toBe(false);
    expect(m.clearShared).not.toHaveBeenCalled();
  });

  it('and then signs in again through the live signer', async () => {
    await signedIn(10 * MIN);
    routes['/api/auth/refresh'] = reply(503);
    routes['/api/auth/challenge'] = reply(503);
    m.nostr = { ...m.nostr, signer: { getPublicKey: async () => PK, signEvent: async (e: unknown) => e } };
    await render();
    await advance(11 * MIN);
    expect(ctx.isAuthenticated()).toBe(false);

    routes['/api/auth/refresh'] = reply(401);
    routes['/api/auth/challenge'] = reply(200, { challenge: 'c', nonce: 'n' });
    routes['/api/auth/verify'] = () =>
      reply(200, { access_token: 'T3', expires_at: iso(60 * MIN), user: { pubkey: PK } })();
    await advance(6 * MIN);
    expect(ctx.isAuthenticated()).toBe(true);
    expect(stored()).toBe('T3');
  });

  it('never asks a browser extension to sign without the user', async () => {
    const getPublicKey = vi.fn(async () => PK);
    await signedIn(10 * MIN);
    m.nostr = { ...m.nostr, authState: { method: 'nip07' }, signer: { getPublicKey, signEvent: async (e: unknown) => e } };
    await render();
    routes['/api/auth/refresh'] = reply(503);
    await advance(11 * MIN);
    routes['/api/auth/refresh'] = reply(401);
    await advance(6 * MIN);
    expect(getPublicKey).not.toHaveBeenCalled();
  });
});

describe('one timer, stopped by sign-out and unmount', () => {
  it('failed API calls during an outage do not add timers', async () => {
    await signedIn();
    routes['/api/auth/refresh'] = reply(503);
    routes['/api/data'] = reply(401);
    await act(async () => {
      await Promise.allSettled([ctx.apiCall('/data'), ctx.apiCall('/data'), ctx.apiCall('/data')]);
    });
    expect(count('/api/auth/refresh')).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => { await ctx.apiCall('/data').catch(() => {}); });
    expect(vi.getTimerCount()).toBe(1);
  });

  it('sign-out stops the retries', async () => {
    await signedIn();
    routes['/api/auth/refresh'] = reply(503);
    await advance(30 * MIN);
    await act(async () => ctx.logout());
    const before = count('/api/auth/refresh');
    await advance(0); // reading a Response queues immediates; let them run
    expect(vi.getTimerCount()).toBe(0);
    await advance(120 * MIN);
    expect(count('/api/auth/refresh')).toBe(before);
  });

  it('unmount stops the retries, also when an answer is still on its way', async () => {
    await signedIn();
    const late = held();
    routes['/api/auth/refresh'] = late.reply;
    await advance(30 * MIN);
    act(() => root.unmount());
    late.release(reply(503));
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(count('/api/auth/refresh')).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(container);
  });
});

describe('late answers', () => {
  it.each<[string, Reply]>([['a new token', renewed()], ['503', reply(503)], ['a network error', offline]])(
    '%s arriving after sign-out does not bring the session back',
    async (_, answer) => {
      await signedIn();
      const late = held();
      routes['/api/auth/refresh'] = late.reply;
      await advance(30 * MIN);
      await act(async () => ctx.logout());
      late.release(answer);
      await advance(120 * MIN);
      expect(stored()).toBeNull();
      expect(ctx.isAuthenticated()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('token-info arriving after sign-out does not bring the session back', async () => {
    localStorage.setItem('access_token', 'T1');
    localStorage.setItem('token_expiry', iso(60 * MIN));
    const late = held();
    routes['/api/auth/token-info'] = late.reply;
    await render();
    await act(async () => ctx.logout());
    late.release(reply(200, { user: { pubkey: PK } }));
    await advance(MIN);
    expect(ctx.isAuthenticated()).toBe(false);
    expect(stored()).toBeNull();
  });

  it('a signer exchange finishing after sign-out does not sign in', async () => {
    const late = held();
    routes['/api/auth/challenge'] = reply(200, { challenge: 'c', nonce: 'n' });
    routes['/api/auth/verify'] = late.reply;
    m.nostr = { ...m.nostr, signer: { getPublicKey: async () => PK, signEvent: async (e: unknown) => e } };
    await render();
    expect(count('/api/auth/verify')).toBe(1);
    await act(async () => ctx.logout());
    late.release(reply(200, { access_token: 'T3', expires_at: iso(60 * MIN), user: { pubkey: PK } }));
    await advance(MIN);
    expect(stored()).toBeNull();
    expect(ctx.isAuthenticated()).toBe(false);
    expect(m.saveShared).not.toHaveBeenCalled();
  });

  it('signing out with a live signer stays signed out', async () => {
    await signedIn();
    m.nostr = { ...m.nostr, signer: { getPublicKey: async () => PK, signEvent: async (e: unknown) => e } };
    await render();
    await act(async () => ctx.logout());
    await advance(MIN);
    expect(count('/api/auth/challenge')).toBe(0);
  });

  it('a refusal of an old token does not end the session another tab renewed', async () => {
    await signedIn();
    const late = held();
    routes['/api/auth/refresh'] = late.reply;
    await advance(30 * MIN);
    localStorage.setItem('access_token', 'T9');
    localStorage.setItem('token_expiry', iso(60 * MIN));
    late.release(reply(401));
    await advance(0);
    expect(ctx.token).toBe('T9');
    expect(ctx.isAuthenticated()).toBe(true);
    expect(m.clearShared).not.toHaveBeenCalled();
  });
});

describe('page load', () => {
  it.each(OUTAGES)('%s from token-info keeps the session and recovers', async (_, outage) => {
    localStorage.setItem('access_token', 'T1');
    localStorage.setItem('token_expiry', iso(60 * MIN));
    routes['/api/auth/token-info'] = outage;
    await render();
    expect(ctx.loading).toBe(false);
    expect(stored()).toBe('T1');
    expect(m.clearShared).not.toHaveBeenCalled();
    routes['/api/auth/token-info'] = reply(200, { user: { pubkey: PK } });
    await advance(MIN);
    expect(ctx.isAuthenticated()).toBe(true);
  });

  it.each([401, 403])('%i from token-info still signs out', async (status) => {
    localStorage.setItem('access_token', 'T1');
    localStorage.setItem('token_expiry', iso(60 * MIN));
    routes['/api/auth/token-info'] = reply(status);
    await render();
    expect(stored()).toBeNull();
    expect(m.clearShared).toHaveBeenCalled();
  });

  it('an expired token during an outage keeps the session, and recovers', async () => {
    localStorage.setItem('access_token', 'T1');
    localStorage.setItem('token_expiry', iso(-MIN));
    routes['/api/auth/refresh'] = reply(503);
    await render();
    expect(ctx.isAuthenticated()).toBe(false);
    expect(stored()).toBe('T1');
    expect(m.clearShared).not.toHaveBeenCalled();
    routes['/api/auth/refresh'] = renewed();
    await advance(MIN);
    expect(ctx.isAuthenticated()).toBe(true);
  });
});

describe('apiCall', () => {
  it('a 401 while the refresh is unavailable fails the call, not the session', async () => {
    await signedIn();
    routes['/api/data'] = reply(401);
    routes['/api/auth/refresh'] = reply(503);
    await act(async () => { await expect(ctx.apiCall('/data')).rejects.toThrow(/try again/i); });
    expect(ctx.isAuthenticated()).toBe(true);
    expect(m.clearShared).not.toHaveBeenCalled();
  });

  it('retries with the renewed token, and a 503 then is only a failed call', async () => {
    await signedIn();
    const answers = [reply(401), reply(503)];
    routes['/api/data'] = () => answers.shift()!();
    await act(async () => { await expect(ctx.apiCall('/data')).rejects.toThrow(); });
    expect(calls.filter((c) => c.path === '/api/data').map((c) => c.auth)).toEqual(['Bearer T1', 'Bearer T2']);
    expect(ctx.isAuthenticated()).toBe(true);
    expect(m.clearShared).not.toHaveBeenCalled();
  });

  it('a 401 on the renewed token still signs out', async () => {
    await signedIn();
    routes['/api/data'] = reply(401);
    await act(async () => { await expect(ctx.apiCall('/data')).rejects.toThrow(/log in again/); });
    expect(ctx.isAuthenticated()).toBe(false);
    expect(m.clearShared).toHaveBeenCalled();
  });
});
