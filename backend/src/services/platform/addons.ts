import { PRODUCT, platformClient } from './entitlements';

export type Addon = 'email' | 'sms';

/**
 * Whether the console says this org bought `addon`. Unlike the subscription check this fails closed:
 * with no console, no cached entitlement, or no `addons` field, the answer is no, so platform mail is
 * never sent for an org that has not paid for it.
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
