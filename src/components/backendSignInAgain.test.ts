/**
 * Signing out and in again without a page load, in an app on
 * BackendAuthProvider. The provider used to allow one signer sign-in per page.
 *
 * Real provider, real sign-in window, real @cloistr/auth, with a fake browser
 * extension and fake HTTP answers.
 *
 * @vitest-environment jsdom
 */
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement as h, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { BackendAuthProvider, useBackendAuth, type BackendAuthContextValue } from './BackendAuthProvider.js';
import { LoginModal } from './LoginModal.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
declare const jsdom: { reconfigure(o: { url: string }): void };

const A = generateSecretKey();
const B = generateSecretKey();
let extensionKey = A;
let logoutStatus: number;
let root: Root;
let container: HTMLDivElement;
let ctx: BackendAuthContextValue;

const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const find = (re: RegExp) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent ?? ''));

function Page() {
  ctx = useBackendAuth();
  return h(LoginModal, { isOpen: !ctx.isAuthenticated(), onClose: () => {} });
}

async function signInWithExtension(key: Uint8Array) {
  extensionKey = key;
  if (!find(/extension/i)) await act(async () => find(/other login/i)!.click());
  await act(async () => find(/extension/i)!.click());
  await wait(100);
}

beforeEach(() => {
  jsdom.reconfigure({ url: 'https://mail.cloistr.xyz/' });
  (window as any).__CLOISTR_CONFIG__ = { signerUrl: 'https://signer.cloistr.xyz', relayUrl: 'wss://relay.cloistr.xyz' };
  (window as any).nostr = {
    getPublicKey: async () => getPublicKey(extensionKey),
    signEvent: async ({ kind, created_at, tags, content }: any) => finalizeEvent({ kind, created_at, tags, content }, extensionKey),
  };
  logoutStatus = 200;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.endsWith('/api/v1/session')) return json({ authenticated: false });
    if (url.endsWith('/auth/challenge')) return json({ challenge: 'c', nonce: 'n' });
    if (url.endsWith('/auth/verify')) {
      const { pubkey } = JSON.parse(init!.body as string).signedEvent;
      return json({ access_token: `token-${pubkey}`, expires_at: new Date(Date.now() + 3_600_000).toISOString(), user: { pubkey } });
    }
    if (url.endsWith('/session/logout')) return json({}, logoutStatus);
    return json({}, 404);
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
  delete (window as any).nostr;
  vi.unstubAllGlobals();
});

it.each([
  ['the signer confirms', 200, A],
  ['the signer does not confirm', 502, A],
  ['the signer confirms, then another key', 200, B],
  ['the signer does not confirm, then another key', 502, B],
])('sign in, sign out (%s), sign in again in the same page', async (_, status, second) => {
  logoutStatus = status;
  await act(async () => { root.render(h(BackendAuthProvider, null, h(Page))); });
  await wait(100);
  await signInWithExtension(A);
  expect(ctx.user?.pubkey).toBe(getPublicKey(A));

  await act(async () => ctx.logout());
  await wait(100);
  expect(ctx.isAuthenticated()).toBe(false);

  await signInWithExtension(second);
  expect(ctx.isAuthenticated()).toBe(true);
  expect(ctx.user?.pubkey).toBe(getPublicKey(second));
  expect(localStorage.getItem('access_token')).toBe(`token-${getPublicKey(second)}`);
});
