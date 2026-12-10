/**
 * The sign-in gate must not drop for even one frame while a returning user's
 * signer is still connecting. Card #378.
 *
 * Everything is real: both providers, the key-switcher bootstrap, @cloistr/auth
 * and its NIP-46 client, and the cookies. Only the network is fake: a relay
 * (WebSocket) with a slow signer behind it, and the signer's and app's HTTP
 * answers. React runs outside act(), so it commits when it would in a browser,
 * and updates to different contexts can land in different frames.
 *
 * The app records every commit it takes part in. Committing once while not
 * signed in is the bug: a flash of the signed-out page.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement as h, useLayoutEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip44, type Event } from 'nostr-tools';
import { useNostrAuth } from '../auth/index.js';
import { SharedAuthProvider } from './SharedAuthProvider.js';
import { BackendAuthProvider, useBackendAuth } from './BackendAuthProvider.js';

declare const jsdom: { reconfigure(o: { url: string }): void };

const SIGNER = 'https://signer.cloistr.xyz';
const USER_SK = generateSecretKey();
const USER_PK = getPublicKey(USER_SK);
/** Longer than the providers' own 100 ms start timer, so its re-runs happen mid-connect. */
const APPROVAL_DELAY = 400;
const REPLY_DELAY = 30;

const later = (ms: number, fn: () => void) => setTimeout(fn, ms);

/** A relay that forwards events, with the user's remote signer listening on it. */
class FakeRelay {
  static readonly OPEN = 1;
  static sockets = new Set<FakeRelay>();
  static publish(event: Event) {
    for (const ws of FakeRelay.sockets) {
      for (const [id, to] of ws.subs) {
        if (event.tags.some(([k, v]) => k === 'p' && to.includes(v))) {
          ws.onmessage?.({ data: JSON.stringify(['EVENT', id, event]) });
        }
      }
    }
  }
  /** Something the signer says to a client. */
  static fromSigner(client: string, message: unknown) {
    const key = nip44.v2.utils.getConversationKey(USER_SK, client);
    FakeRelay.publish(finalizeEvent({
      kind: 24133, tags: [['p', client]], created_at: Math.floor(Date.now() / 1000),
      content: nip44.v2.encrypt(JSON.stringify(message), key),
    }, USER_SK));
  }

  readyState = 0;
  subs = new Map<string, string[]>();
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (m: { data: string }) => void;

  constructor(readonly url: string) {
    FakeRelay.sockets.add(this);
    later(5, () => { this.readyState = 1; this.onopen?.(); });
  }
  send(raw: string) {
    const [type, a, b] = JSON.parse(raw);
    if (type === 'REQ') this.subs.set(a, b['#p'] ?? []);
    if (type === 'EVENT') void this.askSigner(a as Event);
  }
  async askSigner(event: Event) {
    const { id, method, params } = JSON.parse(await nip04.decrypt(USER_SK, event.pubkey, event.content));
    const result =
      method === 'get_public_key' ? USER_PK
      : method === 'sign_event' ? JSON.stringify(finalizeEvent(JSON.parse(params[0]), USER_SK))
      : 'ack';
    later(REPLY_DELAY, () => FakeRelay.fromSigner(event.pubkey, { id, result }));
  }
  close() { this.readyState = 3; FakeRelay.sockets.delete(this); this.onclose?.(); }
  addEventListener() {}
  removeEventListener() {}
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  await new Promise((r) => later(10, () => r(null)));
  switch (url) {
    case `${SIGNER}/api/v1/session`: return json({ authenticated: true });
    case `${SIGNER}/api/v1/keys`: return json({ keys: [{ id: 'k1', pubkey: USER_PK, is_primary: true }] });
    case `${SIGNER}/api/v1/nostrconnect/session`: {
      const uri = new URL(JSON.parse(init!.body as string).uri);
      const client = uri.host || uri.pathname.replace(/\//g, '');
      later(APPROVAL_DELAY, () => FakeRelay.fromSigner(client, { id: 'approval', result: uri.searchParams.get('secret') }));
      return json({ success: true });
    }
    case '/api/auth/challenge': return json({ challenge: 'c', nonce: 'n' });
    case '/api/auth/verify':
      return json({ access_token: 'T', expires_at: new Date(Date.now() + 3_600_000).toISOString(), user: { pubkey: USER_PK } });
    default: return json({}, 404);
  }
}

/** One entry per commit of the app: was the user signed in on that frame? */
let frames: boolean[];
/** Every distinct thing that was on the page, in order. */
let screens: string[];
let container: HTMLDivElement;
let root: Root;
let observer: MutationObserver;

const Frame = ({ signedIn }: { signedIn: boolean }) => {
  useLayoutEffect(() => { frames.push(signedIn); });
  return h('main', null, 'APP');
};
const SharedApp = () => h(Frame, { signedIn: useNostrAuth().authState.isConnected });
const BackendApp = () => h(Frame, { signedIn: useBackendAuth().isAuthenticated() });

const PROVIDERS: Array<[string, () => ReactNode]> = [
  ['SharedAuthProvider', () => h(SharedAuthProvider, null, h(SharedApp))],
  ['BackendAuthProvider', () => h(BackendAuthProvider, null, h(BackendApp))],
];

beforeEach(() => {
  jsdom.reconfigure({ url: 'https://tasks.cloistr.xyz/' });
  (window as any).__CLOISTR_CONFIG__ = { signerUrl: SIGNER, relayUrl: 'wss://relay.cloistr.xyz' };
  vi.stubGlobal('WebSocket', FakeRelay);
  vi.stubGlobal('fetch', fakeFetch);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  frames = [];
  screens = [];
  container = document.createElement('div');
  document.body.appendChild(container);
  observer = new MutationObserver(() => {
    const text = container.textContent ?? '';
    const screen = text.includes('APP') ? 'app' : text.includes('Signing you in') ? 'gate' : text === '' ? 'blank' : text;
    if (screens[screens.length - 1] !== screen) screens.push(screen);
  });
  observer.observe(container, { childList: true, subtree: true, characterData: true });
  root = createRoot(container);
});

afterEach(() => {
  observer.disconnect();
  root.unmount();
  container.remove();
  FakeRelay.sockets.clear();
  for (const c of document.cookie.split('; ')) {
    document.cookie = `${c.split('=')[0]}=; domain=.cloistr.xyz; path=/; max-age=0`;
  }
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(PROVIDERS)('%s with a slow signer', (_, app) => {
  it.each([
    ['a shared session cookie', true],
    ['only the signer knowing the session', false],
  ])('%s: the app never commits a signed-out frame', async (__, cookie) => {
    if (cookie) {
      for (const [k, v] of [['method', 'nip46'], ['pubkey', USER_PK]]) {
        document.cookie = `cloistr_auth_${k}=${v}; domain=.cloistr.xyz; path=/; secure`;
      }
    }
    const started = Date.now();
    root.render(app());
    await vi.waitFor(() => expect(frames).toContain(true), { timeout: 5_000, interval: 5 });
    // The connect really was slow: the gate had time to drop.
    expect(Date.now() - started).toBeGreaterThan(APPROVAL_DELAY);
    await new Promise((r) => later(300, () => r(null)));

    expect(frames).not.toContain(false);
    // Once up, the gate gives way to the app exactly once, for good.
    expect(screens.filter((s) => s !== 'blank')).toEqual(['gate', 'app']);
  });
});
