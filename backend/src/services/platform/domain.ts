import config from '../../config';

/**
 * Every hostname this app knows about, derived from one environment variable.
 *
 * The platform root domain is configuration, never a source constant;
 * `scripts/ci/check-platform-boundaries.sh` keeps it that way.
 */

/** This application's label in the console's host scheme: `{slug}-<label>.app.<root>`. */
export const APP_LABEL = 'stewardpos';

/** The console's slug rule, so a host this app derives is one the console could have issued. */
const SLUG = /^[a-z][a-z0-9-]{1,30}$/;

/** The platform root domain, or null on a standalone install. Null is not an error. */
export function rootDomain(): string | null {
  const value = config.platform.rootDomain?.trim();
  return value ? value : null;
}

/** Hosted (multi-tenant) mode: the console routes hosts to this app, and a token must name its org. */
export function isHosted(): boolean {
  return rootDomain() !== null || Boolean(config.platform.consoleUrl);
}

/** Whether `slug` is one the console could have issued. */
export function isValidSlug(slug: string): boolean {
  return SLUG.test(slug);
}

/** The inverse of `extractTenantSlug`: the https origin of an org's own host. Hosted only. */
export function tenantOrigin(slug: string): string {
  const root = rootDomain();
  if (!root) throw new Error('A tenant URL needs PLATFORM_ROOT_DOMAIN');
  return `https://${slug}-${APP_LABEL}.app.${root}`;
}

/**
 * The organization slug in a Host header, or null.
 *
 * Ports are stripped, case is ignored, and anything that is not exactly `{slug}-stewardpos.app.<root>`
 * returns null, including a host for a different Steward application, which must not resolve here.
 */
export function extractTenantSlug(host: string | null | undefined): string | null {
  const root = rootDomain()?.split(':')[0].toLowerCase();
  if (!host || !root) return null;

  const hostname = host.split(':')[0].trim().toLowerCase();
  const suffix = `.app.${root}`;
  if (!hostname.endsWith(suffix)) return null;

  const label = hostname.slice(0, -suffix.length);
  const marker = `-${APP_LABEL}`;
  if (!label.endsWith(marker)) return null;

  const slug = label.slice(0, -marker.length);
  return isValidSlug(slug) ? slug : null;
}
