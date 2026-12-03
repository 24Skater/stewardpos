import { describe, it, expect } from 'vitest';
import { signState, verifyState, newNonce } from '../qboState';

const base = { orgId: '00000000-0000-0000-0000-000000000001', userId: 'u1', nonce: 'n', exp: 2_000 };

describe('qbo state', () => {
  it('round-trips a signed state before it expires', () => {
    expect(verifyState(signState(base), 1_000)).toEqual(base);
  });

  it('rejects an expired state', () => {
    expect(verifyState(signState(base), 2_000)).toBeNull();
  });

  it('rejects a tampered body or signature', () => {
    const [body, sig] = signState(base).split('.');
    const forged = Buffer.from(JSON.stringify({ ...base, orgId: '00000000-0000-0000-0000-000000000002' })).toString('base64url');
    expect(verifyState(`${forged}.${sig}`, 1_000)).toBeNull();
    expect(verifyState(`${body}.${sig}x`, 1_000)).toBeNull();
    expect(verifyState(`${body}.${sig}.extra`, 1_000)).toBeNull();
  });

  it('rejects non-strings and malformed payloads', () => {
    expect(verifyState(undefined, 0)).toBeNull();
    expect(verifyState('nodot', 0)).toBeNull();
    expect(verifyState(signState({ ...base, exp: 'soon' } as never), 0)).toBeNull();
  });

  it('makes unique nonces', () => {
    expect(newNonce()).not.toBe(newNonce());
  });
});
