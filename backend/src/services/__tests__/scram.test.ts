import { describe, it, expect } from 'vitest';
import { scramSha256Verifier } from '../scram';

describe('scramSha256Verifier', () => {
  it('matches a known vector (password "pencil", the RFC 7677 salt, 4096 iterations)', () => {
    // Independently computed with Python's hashlib.pbkdf2_hmac / hmac, not with this module.
    const salt = Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64');

    expect(scramSha256Verifier('pencil', salt)).toBe(
      'SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$WG5d8oPm3OtcPnkdi4Uo7BkeZkBFzpcXkuLmtbsT4qY=:wfPLwcE6nTWhTAmQ7tl2KeoiWGPlZqQxSrmfPwDl2dU='
    );
  });

  it('uses a fresh 16-byte salt each time and never contains the password', () => {
    const a = scramSha256Verifier('s3cret-value');
    const b = scramSha256Verifier('s3cret-value');

    expect(a).not.toBe(b);
    expect(a).not.toContain('s3cret-value');
    expect(Buffer.from(a.split('$')[1].split(':')[1], 'base64')).toHaveLength(16);
  });
});
