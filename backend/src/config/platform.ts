/** Prefix of this app's console service token (`stw_svc_pos_<secret>`), and the secret's minimum length. */
export const SERVICE_TOKEN_PREFIX = 'stw_svc_pos_';
const MIN_SECRET_LENGTH = 32;

interface PlatformSettings {
  rootDomain?: string;
  consoleUrl?: string;
  serviceToken?: string;
}

/**
 * Refuses a half-configured hosted install at startup. With the host check on but no way to ask the
 * console (or to accept its calls), tenants would be served unmetered and unprovisionable, which is
 * worse than not starting. All three unset is a standalone shop and always valid.
 */
export function assertPlatformConfig(platform: PlatformSettings, nodeEnv: string): void {
  const { rootDomain, consoleUrl, serviceToken } = platform;

  if (rootDomain && (!consoleUrl || !serviceToken)) {
    throw new Error('PLATFORM_ROOT_DOMAIN needs PLATFORM_CONSOLE_URL and PLATFORM_SERVICE_TOKEN as well.');
  }
  if (serviceToken && (!serviceToken.startsWith(SERVICE_TOKEN_PREFIX) || serviceToken.length < SERVICE_TOKEN_PREFIX.length + MIN_SECRET_LENGTH)) {
    throw new Error(`PLATFORM_SERVICE_TOKEN must be ${SERVICE_TOKEN_PREFIX} followed by a secret of at least ${MIN_SECRET_LENGTH} characters.`);
  }
  if (consoleUrl) {
    let url: URL;
    try {
      url = new URL(consoleUrl);
    } catch {
      throw new Error('PLATFORM_CONSOLE_URL is not a valid URL.');
    }
    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && (isLocal || nodeEnv !== 'production'));
    if (!allowed) throw new Error('PLATFORM_CONSOLE_URL must be https (http is allowed for localhost, or outside production).');
  }
}
