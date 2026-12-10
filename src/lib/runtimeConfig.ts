/**
 * Reads the container runtime config (window.__CLOISTR_CONFIG__) written by
 * each image's nginx at startup into /config.js.
 *
 * FAILS CLOSED. There are no production defaults here: a staging or
 * self-hosted page whose /config.js failed to load, or left a key out, used
 * to talk silently to the production signer. Now:
 *  - signerUrl must be in the config; without it the getter throws
 *    RuntimeConfigError and puts a visible error on the page.
 *  - baseDomain and environment come from the config, or else from the
 *    page's OWN hostname when it is a cloistr.xyz or staging.cloistr.xyz
 *    host (a page never points at a different environment than its own).
 *    On any other host they too must be configured.
 *
 * The shape matches @cloistr/collab-common/config's RuntimeConfig, but we
 * read the global directly to avoid a package dependency.
 */

const RUNTIME_CONFIG_GLOBAL = '__CLOISTR_CONFIG__';

interface CloistrRuntimeConfig {
  relayUrl?: string;
  signerUrl?: string;
  baseDomain?: string;
  cookieDomain?: string;
  environment?: string;
  services?: Record<string, string>;
}

export class RuntimeConfigError extends Error {
  constructor(readonly key: string) {
    super(
      `Cloistr runtime config has no "${key}". /config.js did not load or does not set it, ` +
        `so this page will not guess which server to use.`,
    );
    this.name = 'RuntimeConfigError';
  }
}

const ERROR_ELEMENT_ID = 'cloistr-config-error';

/** Shows the missing keys at the top of the page, outside any React tree. */
function showConfigError(key: string): void {
  if (typeof document === 'undefined') return;
  const parent = document.body ?? document.documentElement;
  if (!parent) return;
  let el = document.getElementById(ERROR_ELEMENT_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = ERROR_ELEMENT_ID;
    el.setAttribute('role', 'alert');
    el.setAttribute(
      'style',
      'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:12px 16px;' +
        'background:#7f1d1d;color:#fff;font:14px/1.4 system-ui,sans-serif;',
    );
    el.dataset.keys = '';
    parent.appendChild(el);
  }
  const keys = new Set((el.dataset.keys ?? '').split(',').filter(Boolean));
  keys.add(key);
  el.dataset.keys = [...keys].join(',');
  el.textContent =
    `This page is not configured: /config.js is missing ${[...keys].join(', ')}. ` +
    `It will not connect to any server until that is fixed.`;
}

function missing(key: string): never {
  showConfigError(key);
  throw new RuntimeConfigError(key);
}

/** Environment and base domain implied by the page's own hostname, if it is a Cloistr host. */
function ownHost(): { environment: string; baseDomain: string } | null {
  if (typeof window === 'undefined') return null;
  const hostname = window.location.hostname;
  if (hostname.endsWith('.staging.cloistr.xyz') || hostname === 'staging.cloistr.xyz') {
    return { environment: 'staging', baseDomain: 'staging.cloistr.xyz' };
  }
  if (hostname.endsWith('.cloistr.xyz') || hostname === 'cloistr.xyz') {
    return { environment: 'production', baseDomain: 'cloistr.xyz' };
  }
  return null;
}

function getRuntimeConfig(): CloistrRuntimeConfig {
  if (typeof window === 'undefined') return {};
  const raw = (window as any)[RUNTIME_CONFIG_GLOBAL];
  if (!raw || typeof raw !== 'object') return {};
  return raw;
}

export function getSignerUrl(): string {
  const cfg = getRuntimeConfig();
  if (typeof cfg.signerUrl === 'string' && cfg.signerUrl !== '') return cfg.signerUrl;
  return missing('signerUrl');
}

export function getSignerHostname(url: string): string {
  try { return new URL(url).hostname; } catch { return url; }
}

export function getCookieDomain(): string {
  const cfg = getRuntimeConfig();
  if (typeof cfg.cookieDomain === 'string' && cfg.cookieDomain !== '') return cfg.cookieDomain;
  if (typeof window !== 'undefined') {
    const hostname = window.location.hostname;
    if (hostname.endsWith('.staging.cloistr.xyz') || hostname === 'staging.cloistr.xyz') {
      return '.staging.cloistr.xyz';
    }
    if (hostname.endsWith('.cloistr.xyz') || hostname === 'cloistr.xyz') {
      return '.cloistr.xyz';
    }
  }
  return '';
}

export function isCloistrHostname(): boolean {
  if (typeof window === 'undefined') return false;
  const hostname = window.location.hostname;
  return hostname.endsWith('cloistr.xyz') || hostname === 'cloistr.xyz';
}

export function getBaseDomain(): string {
  const cfg = getRuntimeConfig();
  if (typeof cfg.baseDomain === 'string' && cfg.baseDomain !== '') return cfg.baseDomain;
  return ownHost()?.baseDomain ?? missing('baseDomain');
}

export function getEnvironment(): string {
  const cfg = getRuntimeConfig();
  if (typeof cfg.environment === 'string' && cfg.environment !== '') return cfg.environment;
  return ownHost()?.environment ?? missing('environment');
}

/** True for a string that parses as an absolute http: or https: URL. */
function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value.trim());
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Per-service URL overrides from config.services, keyed by service id (plus
 * "privacy" and "terms" for the footer).
 *
 * Only absolute http(s) URLs are kept. These values go straight into href, so
 * a javascript: or data: value (any case, leading whitespace) would be a live
 * script link (React 18 renders javascript: hrefs; 19 still renders data:).
 * A rejected value is dropped, exactly as if it were unset, so the caller's
 * default applies.
 */
export function getServiceUrlOverrides(): Record<string, string> {
  const cfg = getRuntimeConfig();
  const out: Record<string, string> = {};
  if (!cfg.services || typeof cfg.services !== 'object') return out;
  for (const [id, url] of Object.entries(cfg.services)) {
    if (isHttpUrl(url)) out[id] = url.trim();
  }
  return out;
}
