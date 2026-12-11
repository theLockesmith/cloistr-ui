/**
 * Two tabs of one app, and answers that are about permission.
 *
 * Two providers on one page stand in for two tabs: they share localStorage and
 * navigator.locks and nothing else. The fake backend rotates tokens as
 * cloistr-email's does: a token works for one refresh only.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement as h, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const m = vi.hoisted(() => ({
  clearShared: vi.fn(),
  nostr: { signer: null, authState: { method: 'nip46' }, connectNip07: async () => {}, disconnect: async () => {} },
  keys: {
    resolveSigner: async () => { throw new Error('unused'); },
    bootstrapKeys: async () => false,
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
  saveSharedSession: () => {}, clearSharedSession: m.clearShared, getSharedSession: () => null,
  isCloistrDomain: () => false, renewSession: () => {}, hasSharedSession: () => false,
  isSignedOut: () => false, markSignedOut: () => {}, clearSignedOut: () => {},
}));

import { BackendAuthProvider, useBackendAuth, type BackendAuthContextValue } from './BackendAuthProvider.js';

const MIN = 60_000;
const PK = 'ab'.repeat(32);
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const after = (ms: number, r: Response) => new Promise<Response>((res) => { setTimeout(() => res(r), ms); });

/** navigator.locks.request, as far as it is used: one holder at a time, in order. */
function fakeLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request: (_name: string, fn: () => Promise<unknown>) => {
      const run = tail.then(fn);
      tail = run.catch(() => {});
      return run;
    },
  };
}

let tabs: Array<{ root: Root; ctx: BackendAuthContextValue }>;
let valid: string;
let refreshes: string[];
let dataReply: (token: string) => Response;
let refreshReply: ((token: string) => Promise<Response>) | null;

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function openTab() {
  const tab = { root: createRoot(document.createElement('div')), ctx: null as unknown as BackendAuthContextValue };
  const Probe = () => { tab.ctx = useBackendAuth(); return null; };
  await act(async () => {
    tab.root.render(h(BackendAuthProvider, { config: { signerUrl: 'https://signer.test' }, children: h(Probe) }));
    await vi.advanceTimersByTimeAsync(0);
  });
  tabs.push(tab);
  return tab;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  m.clearShared.mockClear();
  tabs = [];
  valid = 'T1';
  refreshes = [];
  refreshReply = null;
  dataReply = () => json(200, { ok: true });
  localStorage.setItem('access_token', 'T1');
  localStorage.setItem('token_expiry', iso(60 * MIN));
  localStorage.setItem('user_pubkey', PK);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
    if (url.endsWith('/auth/token-info')) return token === valid ? json(200, { user: { pubkey: PK } }) : json(401);
    if (url.endsWith('/auth/refresh')) {
      refreshes.push(token);
      if (refreshReply) return refreshReply(token);
      if (token !== valid) return json(401); // at once
      valid = `T${Number(valid.slice(1)) + 1}`;
      return after(200, json(200, { access_token: valid, expires_at: iso(60 * MIN) })); // the new token travels slowly
    }
    return dataReply(token);
  });
});

afterEach(() => {
  tabs.forEach(({ root }) => act(() => root.unmount()));
  delete (navigator as { locks?: unknown }).locks;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('two tabs', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'locks', { value: fakeLocks(), configurable: true });
  });

  it('whose refresh is due at the same moment both stay signed in, with one refresh', async () => {
    const [a, b] = [await openTab(), await openTab()];
    await advance(31 * MIN);
    expect(refreshes).toEqual(['T1']);
    for (const { ctx } of [a, b]) {
      expect(ctx.isAuthenticated()).toBe(true);
      expect(ctx.token).toBe('T2');
    }
    expect(m.clearShared).not.toHaveBeenCalled();
    await advance(31 * MIN);
    expect(refreshes).toEqual(['T1', 'T2']);
  });

  it('a sign-out in one ends the other, which does not refresh after it', async () => {
    const [a, b] = [await openTab(), await openTab()];
    refreshReply = () => new Promise(() => {});
    await advance(30 * MIN); // a holds the lock, b waits for it
    await act(async () => a.ctx.logout());
    await advance(MIN);
    expect(refreshes).toHaveLength(1);
    expect(b.ctx.isAuthenticated()).toBe(false);
  });

  it('a refresh that hangs in one does not block the other for good', async () => {
    const [a] = [await openTab(), await openTab()];
    refreshReply = (token) => {
      refreshReply = null;
      void token;
      return new Promise(() => {});
    };
    await advance(32 * MIN);
    expect(refreshes.length).toBeGreaterThan(1);
    expect(localStorage.getItem('access_token')).toBe('T2');
    expect(a.ctx.isAuthenticated()).toBe(true);
  });
});

it('a browser without navigator.locks still refreshes', async () => {
  const { ctx: _, ...tab } = await openTab();
  void tab;
  await advance(31 * MIN);
  expect(refreshes).toEqual(['T1']);
  expect(tabs[0].ctx.token).toBe('T2');
});

describe('apiCall and 403', () => {
  const call = () => act(async () => {
    const p = tabs[0].ctx.apiCall('/data').then(() => 'ok', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(1_000);
    result = await p;
  });
  let result: string;

  it('a lasting 403 fails the call with its own message and keeps the session', async () => {
    await openTab();
    dataReply = () => json(403, { error: 'You cannot edit this mailbox' });
    await call();
    expect(result).toBe('You cannot edit this mailbox');
    expect(tabs[0].ctx.isAuthenticated()).toBe(true);
    expect(m.clearShared).not.toHaveBeenCalled();
  });

  it('a 403 keeps its own message when the refresh is unavailable', async () => {
    await openTab();
    dataReply = () => json(403, { error: 'You cannot edit this mailbox' });
    refreshReply = async () => json(503);
    await call();
    expect(result).toBe('You cannot edit this mailbox');
    expect(tabs[0].ctx.isAuthenticated()).toBe(true);
  });

  it('a 403 that a new token cures still succeeds', async () => {
    await openTab();
    dataReply = (token) => (token === 'T2' ? json(200) : json(403));
    await call();
    expect(result).toBe('ok');
  });

  it('a 403 that says to log in again still signs out', async () => {
    await openTab();
    dataReply = () => json(403, { action: 'login_required' });
    await call();
    expect(tabs[0].ctx.isAuthenticated()).toBe(false);
  });

  it('a lasting 401 still signs out', async () => {
    await openTab();
    dataReply = () => json(401);
    await call();
    expect(tabs[0].ctx.isAuthenticated()).toBe(false);
    expect(m.clearShared).toHaveBeenCalled();
  });
});
