import db from './database';

export type MailChannel = 'email' | 'sms';
/** 'platform' is for the platform's own mail (provisioning, passwords); everything else is 'tenant'. */
export type MailPurpose = 'tenant' | 'platform';

export const NOT_SET_UP: Record<MailChannel, string> = {
  email: 'Email is not set up for this organization',
  sms: 'SMS is not set up for this organization',
};

export const ADDON_INACTIVE: Record<MailChannel, string> = {
  email: 'The email add-on is not active for this organization',
  sms: 'The SMS add-on is not active for this organization',
};

/** shortcut: check-then-send is not atomic, so a burst can overshoot the cap by a few; fine for a reputation guard. */
export async function overDailyCap(channel: MailChannel, cap: number): Promise<boolean> {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  return (await db.getAdapter().countPlatformMessagesSince(channel, since)) >= cap;
}

export const capMessage = (channel: MailChannel): string =>
  `This organization has reached its daily limit for platform ${channel === 'email' ? 'email' : 'text messages'}; try again tomorrow`;

/** A display name that cannot break out of the quoted header. */
export function displayName(name: unknown): string {
  return String(name ?? '').replace(/["<>\r\n\\]/g, '').trim().slice(0, 80);
}

/** `Name <a@b>` or a bare address, down to the address. */
export function bareAddress(from: string): string {
  return /<([^>]+)>/.exec(from)?.[1] ?? from;
}
