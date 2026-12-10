import type { Service } from './service-data.js';
import { defaultServices } from './service-data.js';
import { getBaseDomain, getServiceUrlOverrides } from './runtimeConfig.js';

export const cloistrServices: Service[] = defaultServices;

/**
 * Get a service by ID
 */
export function getServiceById(id: string): Service | undefined {
  return cloistrServices.find(s => s.id === id);
}

/** The production domain the catalog's URLs are written against. */
const PRODUCTION_DOMAIN = 'cloistr.xyz';

/**
 * The host label a service lives under, read from its production URL in the
 * catalog: "me" for Identity, "stash" for Files, "mail" for Email, and "" for
 * Home (the bare domain). The id is NOT the host: building hosts from ids gave
 * identity./files./email./home. hosts that do not exist.
 */
export function serviceHostLabel(service: Service): string {
  const host = new URL(service.url).hostname;
  if (host === PRODUCTION_DOMAIN) return '';
  if (host.endsWith(`.${PRODUCTION_DOMAIN}`)) return host.slice(0, -(PRODUCTION_DOMAIN.length + 1));
  return service.id;
}

/**
 * Build service URL for a base domain (cloistr.xyz, staging.cloistr.xyz, or a
 * self-hosted one). For cloistr.xyz this returns the catalog URL unchanged.
 */
export function buildServiceUrl(
  serviceId: string,
  baseDomain: string,
  useSubdomains: boolean = true
): string {
  const service = getServiceById(serviceId);
  if (!service) return `https://${baseDomain}`;

  const label = serviceHostLabel(service);
  if (!label) return `https://${baseDomain}`;
  if (useSubdomains) {
    // e.g., stash.example.com
    return `https://${label}.${baseDomain}`;
  } else {
    // e.g., example.com/files
    return `https://${baseDomain}/${serviceId}`;
  }
}

/**
 * Create services array for a custom domain
 */
export function createServicesForDomain(
  baseDomain: string,
  useSubdomains: boolean = true
): Service[] {
  return cloistrServices.map(service => ({
    ...service,
    url: buildServiceUrl(service.id, baseDomain, useSubdomains),
  }));
}

/**
 * The service list for THIS page: the catalog on its base domain (from
 * config, or the page's own cloistr.xyz / staging.cloistr.xyz hostname), with
 * the config's per-service overrides winning. On cloistr.xyz with no overrides
 * it is exactly `defaultServices`.
 */
export function resolveServices(baseDomain: string = getBaseDomain()): Service[] {
  const overrides = getServiceUrlOverrides();
  return createServicesForDomain(baseDomain).map(s =>
    overrides[s.id] ? { ...s, url: overrides[s.id] } : s,
  );
}

/** URL of one service on this page's site (see resolveServices). */
export function resolveServiceUrl(serviceId: string): string {
  const override = getServiceUrlOverrides()[serviceId];
  if (override) return override;
  return buildServiceUrl(serviceId, getBaseDomain());
}
