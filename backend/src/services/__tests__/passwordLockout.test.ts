import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcryptjs';
import { verifyPasswordLogin } from '../passwordLockout';
import config from '../../config';

/**
 * The lockout that `POST /api/auth/login` had none of.
 *
 * `loginLimiter` counts per IP, so an attacker with a few hundred addresses had
 * effectively unlimited attempts against any one account — while the six-digit
 * PIN beside it locked after five. These assert the two properties that matter:
 * the counting actually happens, and a locked account is indistinguishable from
 * a wrong password unless the caller already knows the password.
 */

const PASSWORD = 'correct-horse-battery-staple';
let hash: string;

// Sign-in reads the identity (T-62b); on SQLite the adapter's identity store holds the counters.
const recordPasswordFailure = vi.fn();
const clearPasswordFailures = vi.fn();

// Only what this service touches; it never resolves an identity itself.
const adapter = { identityStore: () => ({ recordPasswordFailure, clearPasswordFailures }) } as never;

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: 'i1',
    email: 'admin@shop.example',
    passwordHash: hash,
    mustChangePassword: false,
    sessionVersion: 0,
    memberships: [],
    inactiveMemberships: [],
    passwordFailedCount: 0,
    passwordLockedUntil: null,
    ...overrides,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  hash = hash ?? (await bcrypt.hash(PASSWORD, 10));
});

describe('verifyPasswordLogin', () => {
  it('admits the right password and clears the counter', async () => {
    const result = await verifyPasswordLogin(adapter, account({ passwordFailedCount: 3 }), PASSWORD);

    expect(result.outcome).toBe('ok');
    // Only a clean success clears it. A partial run of failures should not
    // survive a correct sign-in.
    expect(clearPasswordFailures).toHaveBeenCalledWith('i1');
    expect(recordPasswordFailure).not.toHaveBeenCalled();
  });

  it('counts a wrong password without locking, below the threshold', async () => {
    const result = await verifyPasswordLogin(adapter, account({ passwordFailedCount: 2 }), 'wrong');

    expect(result.outcome).toBe('invalid');
    expect(recordPasswordFailure).toHaveBeenCalledWith('i1', 3, null);
  });

  it('locks on the configured failure, and reports when the lock ends', async () => {
    const last = config.security.passwordMaxFailures - 1;
    const before = Date.now();

    const result = await verifyPasswordLogin(adapter, account({ passwordFailedCount: last }), 'wrong');

    // Still just "invalid" to the caller: the lockout must not announce itself
    // to somebody guessing.
    // Still "invalid" to the caller: the lockout must not announce itself to somebody guessing. The route
    // gets the lock time only to audit it in the org the request is for.
    expect(result.outcome).toBe('invalid');

    const [, failedCount, lockedUntil] = recordPasswordFailure.mock.calls[0];
    expect(failedCount).toBe(config.security.passwordMaxFailures);
    expect(lockedUntil).toBeGreaterThanOrEqual(before + config.security.passwordLockoutMs);
    expect(result).toEqual({ outcome: 'invalid', lockedUntil });
  });

  it('refuses a locked account even with the right password', async () => {
    const until = Date.now() + 60_000;
    const result = await verifyPasswordLogin(
      adapter,
      account({ passwordLockedUntil: until }),
      PASSWORD
    );

    // A lockout the correct password walks through protects nothing — a
    // successful guess is precisely what it exists to prevent.
    expect(result).toEqual({ outcome: 'locked', until });
    expect(clearPasswordFailures).not.toHaveBeenCalled();
  });

  it('tells a locked account nothing when the password is also wrong', async () => {
    const result = await verifyPasswordLogin(
      adapter,
      account({ passwordLockedUntil: Date.now() + 60_000 }),
      'wrong'
    );

    // "Locked" would confirm the address exists — the same enumeration leak the
    // decoy comparison closes on the timing side.
    expect(result).toEqual({ outcome: 'invalid' });
  });

  it('does not extend a lockout on further wrong guesses', async () => {
    await verifyPasswordLogin(
      adapter,
      account({ passwordLockedUntil: Date.now() + 60_000, passwordFailedCount: 99 }),
      'wrong'
    );

    // Otherwise an attacker could hold somebody's account shut indefinitely by
    // failing once a minute forever.
    expect(recordPasswordFailure).not.toHaveBeenCalled();
  });

  it('lets an expired lockout through', async () => {
    const result = await verifyPasswordLogin(
      adapter,
      account({ passwordLockedUntil: Date.now() - 1, passwordFailedCount: 99 }),
      PASSWORD
    );

    expect(result.outcome).toBe('ok');
    expect(clearPasswordFailures).toHaveBeenCalledWith('i1');
  });

  it('answers a missing account exactly as a wrong password', async () => {
    const result = await verifyPasswordLogin(adapter, null, 'anything');

    expect(result).toEqual({ outcome: 'invalid' });
    expect(recordPasswordFailure).not.toHaveBeenCalled();
  });

  it('fails closed on a row with no usable hash', async () => {
    const result = await verifyPasswordLogin(adapter, account({ passwordHash: null }), 'anything');

    expect(result).toEqual({ outcome: 'invalid' });
  });

  it('spends real work on a missing account, so timing says nothing', async () => {
    // The property #49 established for the route, now owned by this service.
    await verifyPasswordLogin(adapter, null, 'warmup');

    const started = process.hrtime.bigint();
    await verifyPasswordLogin(adapter, null, 'anything');
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;

    // A bcrypt verify is tens of milliseconds; returning early is microseconds.
    expect(elapsedMs).toBeGreaterThan(10);
  });
});
