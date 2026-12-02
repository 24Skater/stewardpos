import { PRODUCT, platformClient } from './entitlements';

export type Addon = 'email' | 'sms';

/**
 * Whether the console says this org bought `addon`. Unlike the subscription check this fails closed
 * when there is no cache: with no console, no cached entitlement, or no `addons` field, the answer is no.
 * With a cached entitlement the client's 24h fail-open window applies, so a console outage does not
 * suddenly stop mail for an org that has the add-on.
 */
export async function hasAddon(orgId: string, addon: Addon): Promise<boolean> {
  const platform = platformClient();
  if (!platform) return false;
  try {
    return (await platform.getAddons(orgId, PRODUCT)).includes(addon);
  } catch {
    return false;
  }
}
