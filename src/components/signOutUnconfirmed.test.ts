/**
 * Signing out when the signer hangs or fails.
 *
 * The user menu waited for the signer's answer with no limit, and an error
 * answer looked like a plain success. Now sign-out is bounded, says when the
 * signer did not confirm, and no session is restored until it has.
 *
 * Real menu, providers and cookies. Only @cloistr/auth and the network are fake.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement as h, act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
declare const jsdom: { reconfigure(o: { url: string }): void };

const PK = 'ab'.repeat(32);
const PK_B = 'cd'.repeat(32);
const SIGNER = 'https://signer.cloistr.xyz';
const LOGOUT = `${SIGNER}/api/v1/users/session/logout`;
const SIGNED_OUT = { pubkey: null, activePubkey: null, keys: [], isConnected: false, isConnecting: false, isSwitching: false, method: null, error: null };
const SIGNED_IN = { ...SIGNED_OUT, pubkey: PK, activePubkey: PK, keys: [{ pubkey: PK, method: 'nip46' }], isConnected: true, method: 'nip46' };

const m = vi.hoisted(() => ({ auth: {} as Record<string, any> }));
vi.mock('../auth/index.js', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useNostrAuth: () => m.auth,
  useAuthHelpers: () => ({ isAuthenticated: m.auth.authState.isConnected, isNip07Available: true }),
  isNip07Supported: () => true,
  isNip46Supported: () => true,
  isValidBunkerUrl: () => true,
  connectNip07: vi.fn(),
  connectNip46: vi.fn(),
}));
vi.mock('../lib/nip05.js', () => ({ useNip05: () => null, getDefaultIdentityDomain: () => 'cloistr.xyz' }));
vi.mock('../lib/useRelayReconnect.js', () => ({ useRelayReconnect: () => {} }));
vi.mock('./SignerReauthPrompt.js', () => ({ SignerReauthPrompt: () => null }));

import { UserMenu } from './UserMenu.js';
import { LoginModal } from './LoginModal.js';
import { SharedAuthProvider } from './SharedAuthProvider.js';
import { BackendAuthProvider, useBackendAuth } from './BackendAuthProvider.js';

type Reply = () => Promise<Response>;
const reply = (status: number, body: unknown = {}): Reply =>
  () => Promise.resolve(new Response(JSON.stringify(body), { status }));
const hang: Reply = () => new Promise(() => {});
const offline: Reply = () => Promise.reject(new TypeError('Failed to fetch'));

let root: Root;
let container: HTMLDivElement;
let logoutReply: Reply;
let calls: Array<{ url: string; init?: RequestInit }>;

const count = (url: string) => calls.filter((c) => c.url === url).length;
const marker = () => document.cookie.includes('cloistr_signed_out=1');
const notice = () => document.getElementById('cloistr-signout-notice');
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const render = (node: ReactNode) => act(async () => { root.render(node); });
const button = (within: ParentNode, label: string) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === label)!;

/** A page load: same cookies and storage, nothing in memory. */
async function load(node: ReactNode) {
  act(() => root.unmount());
  notice()?.remove();
  m.auth.authState = SIGNED_OUT;
  m.auth.signer = null;
  m.auth.connectViaNostrConnect.mockClear();
  root = createRoot(container);
  await render(node);
  await advance(40_000);
}

/** Signed out, and the signer did not confirm it. */
async function unconfirmedSignOut() {
  logoutReply = reply(502);
  await render(h(UserMenu));
  await clickSignOut();
  await advance(5_000);
  expect(marker()).toBe(true);
}

const find = (re: RegExp) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent ?? ''));

/** Sign in with a browser extension (key PK_B), through the real sign-in window. */
async function signInWithExtension() {
  m.auth.connectNip07 = vi.fn(async () => {
    m.auth.authState = { ...SIGNED_IN, pubkey: PK_B, activePubkey: PK_B, keys: [{ pubkey: PK_B, method: 'nip07' }], method: 'nip07' };
    document.cookie = `cloistr_auth_method=nip07; domain=.cloistr.xyz; path=/; secure`;
    document.cookie = `cloistr_auth_pubkey=${PK_B}; domain=.cloistr.xyz; path=/; secure`;
  });
  if (!find(/extension/i)) await act(async () => find(/other login/i)!.click());
  await act(async () => find(/extension/i)!.click());
  expect(m.auth.connectNip07).toHaveBeenCalled();
  await advance(0);
}

/** Sign in to the signer with a password, through the same window. */
async function signInWithPassword() {
  if (!document.querySelector('input[type=password]')) await act(async () => find(/sign in with cloistr/i)!.click());
  const form = document.querySelector('input[type=password]')!.closest('form')!;
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(count(`${SIGNER}/api/v1/users/login`)).toBe(1);
  await advance(0);
}

async function clickSignOut() {
  await act(async () => container.querySelector<HTMLButtonElement>('.cloistr-user-menu-trigger')!.click());
  const item = document.querySelector<HTMLButtonElement>('.cloistr-user-menu-logout')!;
  await act(async () => item.click());
  return item;
}

beforeEach(() => {
  vi.useFakeTimers();
  jsdom.reconfigure({ url: 'https://tasks.cloistr.xyz/' });
  (window as any).__CLOISTR_CONFIG__ = { signerUrl: SIGNER };
  m.auth = {
    authState: SIGNED_IN,
    signer: null,
    disconnect: vi.fn(async () => { m.auth.authState = SIGNED_OUT; m.auth.signer = null; }),
    connectViaNostrConnect: vi.fn(async () => { throw new Error('no relay in this test'); }),
    setActiveKey: vi.fn(), setKeys: vi.fn(), registerKey: vi.fn(), connectNip07: vi.fn(), connectNip46: vi.fn(),
  };
  calls = [];
  logoutReply = reply(200);
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === LOGOUT) return logoutReply();
    if (url === `${SIGNER}/api/v1/users/login`) return reply(200, { token: 'signer-token' })();
    // The signer still holds this browser's session.
    if (url === `${SIGNER}/api/v1/session`) return reply(200, { authenticated: true })();
    if (url === `${SIGNER}/api/v1/keys`) return reply(200, { keys: [{ id: 'k1', pubkey: PK, is_primary: true }] })();
    return reply(404)();
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  for (const c of document.cookie.split('; ')) {
    document.cookie = `${c.split('=')[0]}=; domain=.cloistr.xyz; path=/; max-age=0`;
  }
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const FAILURES: Array<[string, Reply]> = [
  ['hangs', hang], ['answers 500', reply(500)], ['answers 502', reply(502)], ['cannot be reached', offline],
];

describe('user menu', () => {
  it.each(FAILURES)('signer %s: signs out within 5 seconds and says what is not known', async (_, answer) => {
    logoutReply = answer;
    await render(h(UserMenu));
    await clickSignOut();
    await advance(5_000);
    expect(m.auth.disconnect).toHaveBeenCalledTimes(1);
    expect(notice()?.getAttribute('role')).toBe('alert');
    expect(notice()?.textContent).toMatch(/did not confirm.*Other apps or devices may still be signed in/);
  });

  it.each(FAILURES)("signer %s: the app's own sign-out runs", async (_, answer) => {
    logoutReply = answer;
    const onLogout = vi.fn();
    await render(h(UserMenu, { pubkey: PK, onLogout }));
    await clickSignOut();
    await advance(5_000);
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('signer confirms: signs out at once, with no notice', async () => {
    await render(h(UserMenu));
    await clickSignOut();
    await advance(0);
    expect(m.auth.disconnect).toHaveBeenCalledTimes(1);
    expect(notice()).toBeNull();
  });

  it('the request outlives the page, and is not cancelled at the limit', async () => {
    logoutReply = hang;
    await render(h(UserMenu));
    await clickSignOut();
    await advance(6_000);
    const { init } = calls.find((c) => c.url === LOGOUT)!;
    expect(init).toMatchObject({ method: 'POST', credentials: 'include', keepalive: true });
    expect(init!.signal?.aborted ?? false).toBe(false);
  });

  it('closing the page while waiting still signs out of the app', async () => {
    logoutReply = hang;
    const onLogout = vi.fn();
    await render(h(UserMenu, { pubkey: PK, onLogout }));
    await clickSignOut();
    expect(onLogout).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pagehide'));
    expect(onLogout).toHaveBeenCalledTimes(1);
    await advance(5_000);
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('a second click while waiting does nothing', async () => {
    logoutReply = hang;
    await render(h(UserMenu));
    const item = await clickSignOut();
    await act(async () => item.click());
    expect(container.querySelector<HTMLButtonElement>('.cloistr-user-menu-trigger')!.disabled).toBe(true);
    await advance(5_000);
    expect(count(LOGOUT)).toBe(1);
    expect(m.auth.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('the notice', () => {
  async function unconfirmed() {
    logoutReply = reply(502);
    await render(h(UserMenu));
    await clickSignOut();
    await advance(0);
    expect(notice()).not.toBeNull();
  }

  it('goes when a late confirmation arrives', async () => {
    let answer!: (r: Response) => void;
    logoutReply = () => new Promise((resolve) => { answer = resolve; });
    await render(h(UserMenu));
    await clickSignOut();
    await advance(5_000);
    expect(notice()).not.toBeNull();
    answer(new Response('{}'));
    await advance(0);
    expect(notice()).toBeNull();
  });

  it('can ask the signer again', async () => {
    await unconfirmed();
    logoutReply = reply(200);
    await act(async () => button(notice()!, 'Try again').click());
    await advance(0);
    expect(count(LOGOUT)).toBe(2);
    expect(notice()).toBeNull();
  });

  it('survives a page load until it is dismissed', async () => {
    await unconfirmed();
    await load(h(SharedAuthProvider, null, 'app'));
    expect(notice()).not.toBeNull();
    act(() => button(notice()!, 'Dismiss').click());
    expect(notice()).toBeNull();
    await load(h(SharedAuthProvider, null, 'app'));
    expect(notice()).toBeNull();
  });
});

describe.each([
  ['SharedAuthProvider', () => h(SharedAuthProvider, null, 'app')],
  ['BackendAuthProvider', () => h(BackendAuthProvider, null, 'app')],
])('%s on the next page load', (_, app) => {
  it('restores the signer session when nobody signed out (control)', async () => {
    await load(app());
    expect(m.auth.connectViaNostrConnect).toHaveBeenCalled();
  });

  it.each(FAILURES)('does not sign the user back in after the signer %s', async (__, answer) => {
    logoutReply = answer;
    await render(h(UserMenu));
    await clickSignOut();
    await advance(5_000);
    await load(app());
    expect(m.auth.connectViaNostrConnect).not.toHaveBeenCalled();
    expect(container.textContent).toBe('app');
  });

  it('also when the page closed before the signer answered', async () => {
    logoutReply = hang;
    await render(h(UserMenu));
    await clickSignOut();
    await load(app());
    expect(m.auth.connectViaNostrConnect).not.toHaveBeenCalled();
  });

  it('restores again once a password sign-in has replaced the session', async () => {
    await unconfirmedSignOut();
    await load(h('div', null, app(), h(LoginModal, { isOpen: true, onClose: () => {} })));
    await signInWithPassword();
    expect(marker()).toBe(false);
    await load(app());
    expect(m.auth.connectViaNostrConnect).toHaveBeenCalled();
  });

  it('an extension sign-in does not lift it: nothing is restored on later loads', async () => {
    await unconfirmedSignOut();
    await load(h('div', null, app(), h(LoginModal, { isOpen: true, onClose: () => {} })));
    await signInWithExtension();
    expect(marker()).toBe(true);
    expect(notice()).toBeNull();
    for (let i = 0; i < 2; i++) {
      await load(app());
      expect(m.auth.connectViaNostrConnect).not.toHaveBeenCalled();
      expect(marker()).toBe(true);
    }
    // The extension sign-in is untouched.
    expect(document.cookie).toContain(`cloistr_auth_pubkey=${PK_B}`);
  });

  it('asks the signer again on page load, and stops once it confirms', async () => {
    await unconfirmedSignOut();
    let before = count(LOGOUT);
    await load(app());
    expect(count(LOGOUT)).toBe(before + 1);
    expect(marker()).toBe(true);
    logoutReply = reply(200);
    await load(app());
    expect(marker()).toBe(false);
    expect(notice()).toBeNull();
    before = count(LOGOUT);
    await load(app());
    expect(count(LOGOUT)).toBe(before);
  });

  it('restores again after a confirmed sign-out and a sign-in elsewhere', async () => {
    await render(h(UserMenu));
    await clickSignOut();
    await advance(0);
    await load(app());
    expect(m.auth.connectViaNostrConnect).toHaveBeenCalled();
  });
});

describe('the sign-in window, without one of our providers', () => {
  const page = () => h(LoginModal, { isOpen: true, onClose: () => {} });

  it('a password sign-in clears the marker', async () => {
    await unconfirmedSignOut();
    await render(page());
    await signInWithPassword();
    expect(marker()).toBe(false);
  });

  it('an extension sign-in keeps it, and asks the signer again', async () => {
    await unconfirmedSignOut();
    await render(page());
    const before = count(LOGOUT);
    await signInWithExtension();
    expect(count(LOGOUT)).toBe(before + 1);
    expect(marker()).toBe(true);
  });

  it('an extension sign-in clears it once the signer confirms, and is itself untouched', async () => {
    await unconfirmedSignOut();
    await render(page());
    logoutReply = reply(200);
    await signInWithExtension();
    expect(marker()).toBe(false);
    expect(document.cookie).toContain(`cloistr_auth_pubkey=${PK_B}`);
    expect(m.auth.authState.pubkey).toBe(PK_B);
  });

  it('a password sign-in cancels a sign-out still waiting, so it cannot end the new session', async () => {
    let answer!: (r: Response) => void;
    logoutReply = () => new Promise((resolve) => { answer = resolve; });
    await render(h(UserMenu));
    await clickSignOut();
    await advance(5_000);
    await render(page());
    await signInWithPassword();
    expect(calls.find((c) => c.url === LOGOUT)!.init!.signal!.aborted).toBe(true);
    answer(new Response('{}'));
    await advance(0);
  });
});

it('an extension session does not renew a signer session that should end', async () => {
  const ME = `${SIGNER}/api/v1/users/me`;
  m.auth.authState = { ...SIGNED_IN, method: 'nip07' };
  await render(h(SharedAuthProvider, null, 'app'));
  expect(count(ME)).toBe(1); // control
  await unconfirmedSignOut();
  act(() => root.unmount());
  root = createRoot(container);
  m.auth.authState = { ...SIGNED_IN, method: 'nip07' };
  await render(h(SharedAuthProvider, null, 'app'));
  expect(count(ME)).toBe(1);
});

describe('a restore still running when the user signs out', () => {
  it('is dropped, and does not count as signing in', async () => {
    let connected!: (signer: unknown) => void;
    const cancel = vi.fn();
    m.auth.authState = SIGNED_OUT;
    m.auth.connectViaNostrConnect = vi.fn(async (_p: unknown, onUri: (uri: string, s: unknown) => Promise<void>) => {
      await onUri('nostrconnect://x', { approved: new Promise((r) => { connected = r; }), cancel });
    });
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.endsWith('/nostrconnect/session') ? reply(200, { success: true })() : base(url, init));
    const app = () => h(BackendAuthProvider, null, h(UserMenu, { pubkey: PK, onLogout: () => {} }));
    await render(app());
    await advance(31_000); // past the gate: the app is on screen, the restore is not done
    logoutReply = reply(502);
    await clickSignOut();
    await advance(0);
    expect(cancel).toHaveBeenCalled();
    m.auth.disconnect.mockClear();
    connected({}); // it had already got through
    await advance(0);
    expect(m.auth.registerKey).not.toHaveBeenCalled();
    expect(m.auth.disconnect).toHaveBeenCalled();
    expect(document.cookie).toContain('cloistr_signed_out=1');
  });
});

describe('BackendAuthProvider.logout()', () => {
  let logout: () => void;
  const Probe = () => { logout = useBackendAuth().logout; return null; };

  it('called on its own: signs out at once, and reports a signer that fails', async () => {
    logoutReply = reply(502);
    await load(h(BackendAuthProvider, null, h(Probe)));
    localStorage.setItem('access_token', 'T');
    act(() => logout());
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(m.auth.disconnect).toHaveBeenCalled();
    await advance(0);
    expect(notice()).not.toBeNull();
  });

  it('never sends the app token to the signer', async () => {
    await load(h(BackendAuthProvider, null, h(Probe)));
    localStorage.setItem('access_token', 'APP-TOKEN');
    act(() => logout());
    await advance(0);
    expect(count(LOGOUT)).toBe(1);
    for (const c of calls.filter(({ url }) => url.startsWith(SIGNER))) {
      expect(JSON.stringify([...new Headers(c.init?.headers)])).not.toMatch(/authorization|APP-TOKEN/i);
      expect(String(c.init?.body ?? '')).not.toContain('APP-TOKEN');
    }
  });

  it('called from the user menu: the signer is asked once', async () => {
    await load(h(BackendAuthProvider, null, h(Probe), h(UserMenu, { pubkey: PK, onLogout: () => logout() })));
    await clickSignOut();
    await advance(0);
    expect(count(LOGOUT)).toBe(1);
  });
});
