/**
 * Shared header and footer links must follow the site they are on.
 *
 * Bug: on staging Tasks (0.50.10, same code on 0.51.0) every app-switcher
 * tile, the logo and the footer's Privacy/Terms went to production:
 *  - Header passed services={defaultServices} (production URLs) to
 *    ServiceMenu, so ServiceMenu's own base-domain choice never ran;
 *  - Header's logoHref defaulted to https://cloistr.xyz;
 *  - Footer hardcoded https://cloistr.xyz/privacy and /terms;
 *  - and buildServiceUrl built hosts from the service id, so even the
 *    domain-aware path gave identity./files./email./home. hosts that do not
 *    exist (the real ones are me., stash., mail. and the bare domain).
 *
 * Rendered for real on three sites: staging, a self-hosted domain with
 * per-service overrides, and production (where every URL must be unchanged).
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement as h, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Header } from './Header.js';
import { Footer } from './Footer.js';

// Signed out, no AuthProvider needed: this file is about links, not auth.
vi.mock('../auth/index.js', () => ({
  useNostrAuth: () => ({ authState: { isConnected: false } }),
}));
vi.mock('./LoginModal.js', () => ({ LoginModal: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

declare const jsdom: { reconfigure(o: { url: string }): void };

let container: HTMLDivElement;
let root: Root;

function site(url: string, config: Record<string, unknown>) {
  jsdom.reconfigure({ url });
  (window as any).__CLOISTR_CONFIG__ = config;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.getElementById('cloistr-config-error')?.remove();
  delete (window as any).__CLOISTR_CONFIG__;
});

/** Renders Header, opens the app switcher, returns {logo, tiles by name}. */
function headerLinks(): { logo: string; tiles: Record<string, string> } {
  act(() => root.render(h(Header)));
  const logo = container.querySelector<HTMLAnchorElement>('.cloistr-header-logo')!.getAttribute('href')!;
  const trigger = container.querySelector<HTMLButtonElement>('.cloistr-apps-trigger')!;
  act(() => trigger.click());
  const tiles: Record<string, string> = {};
  document.querySelectorAll<HTMLAnchorElement>('.cloistr-apps-tile').forEach((a) => {
    tiles[a.title] = a.getAttribute('href')!;
  });
  return { logo, tiles };
}

function footerLinks(): Record<string, string> {
  act(() => root.render(h(Footer)));
  const out: Record<string, string> = {};
  container.querySelectorAll<HTMLAnchorElement>('.cloistr-footer-link').forEach((a) => {
    out[a.textContent!.trim()] = a.getAttribute('href')!;
  });
  return out;
}

const SOURCE = 'https://git.aegis-hq.xyz/coldforge';

describe('on production (cloistr.xyz): every URL exactly as before', () => {
  beforeEach(() => site('https://tasks.cloistr.xyz/', { signerUrl: 'https://signer.cloistr.xyz' }));

  it('header', () => {
    expect(headerLinks()).toEqual({
      logo: 'https://cloistr.xyz',
      tiles: {
        Home: 'https://cloistr.xyz',
        Identity: 'https://me.cloistr.xyz',
        Signer: 'https://signer.cloistr.xyz',
        Space: 'https://space.cloistr.xyz',
        Pages: 'https://pages.cloistr.xyz',
        Files: 'https://stash.cloistr.xyz',
        Email: 'https://mail.cloistr.xyz',
        Tasks: 'https://tasks.cloistr.xyz',
        Vault: 'https://vault.cloistr.xyz',
        Discover: 'https://discover.cloistr.xyz',
      },
    });
  });

  it('footer', () => {
    expect(footerLinks()).toEqual({
      Privacy: 'https://cloistr.xyz/privacy',
      Terms: 'https://cloistr.xyz/terms',
      Source: SOURCE,
    });
  });
});

describe('on staging (tasks.staging.cloistr.xyz, base domain from the hostname)', () => {
  beforeEach(() =>
    site('https://tasks.staging.cloistr.xyz/', { signerUrl: 'https://signer.staging.cloistr.xyz' }),
  );

  it('header: logo and every tile on staging, on the real hosts', () => {
    expect(headerLinks()).toEqual({
      logo: 'https://staging.cloistr.xyz',
      tiles: {
        Home: 'https://staging.cloistr.xyz',
        Identity: 'https://me.staging.cloistr.xyz',
        Signer: 'https://signer.staging.cloistr.xyz',
        Space: 'https://space.staging.cloistr.xyz',
        Pages: 'https://pages.staging.cloistr.xyz',
        Files: 'https://stash.staging.cloistr.xyz',
        Email: 'https://mail.staging.cloistr.xyz',
        Tasks: 'https://tasks.staging.cloistr.xyz',
        Vault: 'https://vault.staging.cloistr.xyz',
        Discover: 'https://discover.staging.cloistr.xyz',
      },
    });
  });

  it('footer: staging Privacy and Terms', () => {
    expect(footerLinks()).toEqual({
      Privacy: 'https://staging.cloistr.xyz/privacy',
      Terms: 'https://staging.cloistr.xyz/terms',
      Source: SOURCE,
    });
  });
});

describe('on a self-hosted domain with per-service overrides', () => {
  const overrides = {
    home: 'https://www.example.org',
    files: 'https://drive.example.org',
    signer: 'https://keys.example.org',
  };
  beforeEach(() =>
    site('https://tasks.example.org/', {
      signerUrl: 'https://keys.example.org',
      baseDomain: 'example.org',
      services: overrides,
    }),
  );

  it('header: overrides win, everything else on the configured base domain', () => {
    const { logo, tiles } = headerLinks();
    expect(logo).toBe('https://www.example.org');
    expect(tiles).toEqual({
      Home: 'https://www.example.org',
      Identity: 'https://me.example.org',
      Signer: 'https://keys.example.org',
      Space: 'https://space.example.org',
      Pages: 'https://pages.example.org',
      Files: 'https://drive.example.org',
      Email: 'https://mail.example.org',
      Tasks: 'https://tasks.example.org',
      Vault: 'https://vault.example.org',
      Discover: 'https://discover.example.org',
    });
  });

  it('header: no link anywhere points at cloistr.xyz', () => {
    const { logo, tiles } = headerLinks();
    for (const url of [logo, ...Object.values(tiles)]) expect(url).not.toMatch(/cloistr\.xyz/);
  });

  it('footer: no Privacy/Terms of Cloistr production; only the operator-neutral Source link', () => {
    expect(footerLinks()).toEqual({ Source: SOURCE });
  });

  it('footer: Privacy and Terms appear when the site configures them', () => {
    (window as any).__CLOISTR_CONFIG__.services = {
      ...overrides,
      privacy: 'https://example.org/legal/privacy',
      terms: 'https://example.org/legal/terms',
    };
    expect(footerLinks()).toEqual({
      Privacy: 'https://example.org/legal/privacy',
      Terms: 'https://example.org/legal/terms',
      Source: SOURCE,
    });
  });
});

describe('footer with no base domain known', () => {
  it('renders without Privacy/Terms instead of crashing or guessing production', () => {
    site('https://localhost/', {});
    expect(footerLinks()).toEqual({ Source: SOURCE });
  });
});

describe('config overrides that are not http(s) URLs are ignored, as if unset', () => {
  // config.services is operator-supplied text rendered into href. React 18
  // renders javascript: as a live link (19 blocks it but still renders data:).
  const BAD = {
    'javascript:': 'javascript:alert(1)',
    'javascript: mixed case': 'JaVaScRiPt:alert(1)',
    'javascript: leading space': ' javascript:alert(1)',
    'data:': 'data:text/html,<script>alert(1)</script>',
  };

  for (const [name, bad] of Object.entries(BAD)) {
    describe(name, () => {
      beforeEach(() =>
        site('https://tasks.example.org/', {
          signerUrl: 'https://keys.example.org',
          baseDomain: 'example.org',
          services: { home: bad, files: bad, privacy: bad, terms: bad, signer: 'https://keys.example.org' },
        }),
      );

      it('logo falls back to the site home', () => {
        expect(headerLinks().logo).toBe('https://example.org');
      });

      it('tile falls back to the default host; a valid https override still wins', () => {
        const { tiles } = headerLinks();
        expect(tiles.Files).toBe('https://stash.example.org');
        expect(tiles.Home).toBe('https://example.org');
        expect(tiles.Signer).toBe('https://keys.example.org');
      });

      it('footer: no Privacy/Terms link on a self-hosted site', () => {
        expect(footerLinks()).toEqual({ Source: SOURCE });
      });
    });
  }

  it('on staging, a bad privacy override falls back to staging /privacy', () => {
    site('https://tasks.staging.cloistr.xyz/', {
      signerUrl: 'https://signer.staging.cloistr.xyz',
      services: { privacy: 'javascript:alert(1)', terms: 'https://legal.example.org/terms' },
    });
    expect(footerLinks()).toEqual({
      Privacy: 'https://staging.cloistr.xyz/privacy',
      Terms: 'https://legal.example.org/terms',
      Source: SOURCE,
    });
  });
});
