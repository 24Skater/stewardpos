import crypto from 'node:crypto';

/** Only this hash is stored; the token itself exists in the mailed link and nowhere else. */
export const hashInviteToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

/** 32 random bytes, hex, so the hash input and the link are plain ASCII. */
export const newInviteToken = (): string => crypto.randomBytes(32).toString('hex');

/** A well-formed token is exactly what `newInviteToken` makes; anything else is refused before a lookup. */
export const INVITE_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
