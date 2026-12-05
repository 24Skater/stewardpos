import { AppError } from '../utils/errors';

/**
 * Lockout for gift card code guessing, the shape of `passwordLockout.ts` keyed by caller instead of
 * account: five bad codes (bad check character, or no card with that hash) inside fifteen minutes
 * lock the caller for fifteen minutes. A caller is a register and an IP, counted separately, and
 * either one being locked refuses the request, so rotating one of them does not reset the budget.
 *
 * It guards lookup and checkout alike. Without the checkout half, paying with a guessed code would
 * be an oracle for the lookup limit.
 *
 * A success does not clear the count (unlike a password): otherwise a caller holding one real card
 * could interleave it with guesses forever. Failures simply age out of the window. A locked caller
 * is refused even for a correct code, and further attempts do not extend the lock.
 *
 * shortcut: counters live in this process's memory, so a restart clears them and N instances each
 * allow N times the budget. Move to a table (as the PIN and password counters are) if the API is
 * ever scaled out; at about 73 bits of code entropy this is defense in depth, not the primary control.
 */

export const GIFT_CARD_MAX_FAILURES = 5;
export const GIFT_CARD_FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const GIFT_CARD_LOCKOUT_MS = 15 * 60 * 1000;
/** Bounds memory: past this many tracked callers, expired entries are swept on the next failure. */
const MAX_TRACKED = 10_000;

interface Bucket {
  failures: number[];
  lockedUntil: number;
}

const buckets = new Map<string, Bucket>();

/** Who is asking: the register and the IP, each its own counter. A part that is unknown is not counted. */
export function lockoutKeys(registerId: string | null | undefined, ip: string | undefined): string[] {
  return [registerId ? `register:${registerId}` : '', ip ? `ip:${ip}` : ''].filter(Boolean);
}

export class GiftCardLockedError extends AppError {
  constructor(public readonly retryAfterMs: number) {
    super(
      `Too many incorrect gift card codes. Try again in ${Math.ceil(retryAfterMs / 60_000)} minute(s).`,
      429,
      true,
      'GIFT_CARD_LOCKED',
      { retryAfterSeconds: Math.ceil(retryAfterMs / 1000) }
    );
  }
}

/** Throws a 429 when any key is locked. */
export function assertNotLocked(keys: string[], nowMs: number = Date.now()): void {
  for (const key of keys) {
    const until = buckets.get(key)?.lockedUntil ?? 0;
    if (until > nowMs) throw new GiftCardLockedError(until - nowMs);
  }
}

/** Records one bad code against every key; the fifth inside the window starts the lock. */
export function recordFailure(keys: string[], nowMs: number = Date.now()): void {
  if (buckets.size > MAX_TRACKED) {
    for (const [key, bucket] of buckets) {
      if (bucket.lockedUntil <= nowMs && bucket.failures.every((t) => nowMs - t >= GIFT_CARD_FAILURE_WINDOW_MS)) {
        buckets.delete(key);
      }
    }
  }
  for (const key of keys) {
    const bucket = buckets.get(key) ?? { failures: [], lockedUntil: 0 };
    const recent = bucket.failures.filter((t) => nowMs - t < GIFT_CARD_FAILURE_WINDOW_MS);
    recent.push(nowMs);
    buckets.set(key, {
      failures: recent,
      lockedUntil: recent.length >= GIFT_CARD_MAX_FAILURES ? nowMs + GIFT_CARD_LOCKOUT_MS : bucket.lockedUntil,
    });
  }
}

/** For tests. */
export function resetGiftCardLockouts(): void {
  buckets.clear();
}
