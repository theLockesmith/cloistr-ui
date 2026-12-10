import React from 'react';
import { getBaseDomain, getServiceUrlOverrides, RuntimeConfigError } from '../lib/runtimeConfig.js';

export interface FooterLink {
  /** Link text */
  label: string;
  /** Link URL */
  href: string;
  /** Open in new tab */
  external?: boolean;
}

export interface FooterProps {
  /** Copyright holder name */
  copyrightHolder?: string;
  /** Starting year for copyright */
  copyrightYear?: number;
  /**
   * Links to show in footer. Defaults to this site's Privacy and Terms (see
   * legalLinks) and the Source link.
   */
  links?: FooterLink[];
  /** Additional footer content */
  children?: React.ReactNode;
}

const SOURCE_LINK: FooterLink = { label: 'Source', href: 'https://git.aegis-hq.xyz/coldforge', external: true };

/** Sites that serve Cloistr's own /privacy and /terms pages. */
const CLOISTR_SITES = new Set(['cloistr.xyz', 'staging.cloistr.xyz']);

/**
 * Privacy and Terms for THIS site.
 *
 * - The config's `services.privacy` / `services.terms` win.
 * - cloistr.xyz and staging.cloistr.xyz link to their own /privacy and /terms.
 * - Any other (self-hosted) site gets no Privacy/Terms link unless it
 *   configures one: Cloistr's production policy does not govern another
 *   operator's site, and a guessed https://<domain>/privacy may not exist.
 * - With no base domain known (config missing), the same: no link. The
 *   missing key is already reported on the page by runtimeConfig; a footer
 *   should not crash the app over it.
 */
function legalLinks(): FooterLink[] {
  const overrides = getServiceUrlOverrides();
  let site: string | null = null;
  try {
    site = getBaseDomain();
  } catch (err) {
    if (!(err instanceof RuntimeConfigError)) throw err;
  }
  const onCloistr = site !== null && CLOISTR_SITES.has(site);
  const links: FooterLink[] = [];
  for (const [label, key] of [['Privacy', 'privacy'], ['Terms', 'terms']] as const) {
    const href = overrides[key] || (onCloistr ? `https://${site}/${key}` : '');
    if (href) links.push({ label, href });
  }
  return links;
}

/**
 * Shared footer component
 */
export function Footer({
  copyrightHolder = 'Cloistr',
  copyrightYear = 2026,
  links: linksProp,
  children,
}: FooterProps) {
  const links = linksProp ?? [...legalLinks(), SOURCE_LINK];
  const currentYear = new Date().getFullYear();
  const yearDisplay = copyrightYear === currentYear
    ? String(currentYear)
    : `${copyrightYear}–${currentYear}`;

  return (
    <footer className="cloistr-footer">
      <div className="cloistr-footer-content">
        <div className="cloistr-footer-copyright">
          © {yearDisplay} {copyrightHolder}
        </div>

        {links.length > 0 && (
          <nav className="cloistr-footer-links">
            {links.map(link => (
              <a
                key={link.href}
                href={link.href}
                className="cloistr-footer-link"
                {...(link.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              >
                {link.label}
              </a>
            ))}
          </nav>
        )}

        {children && <div className="cloistr-footer-extra">{children}</div>}
      </div>
    </footer>
  );
}
