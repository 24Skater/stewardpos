import { describe, it, expect } from 'vitest';
import { assertSafeKey } from '../key';

const ORG = '2b2b2b2b-0000-4000-8000-000000000002';

describe('assertSafeKey with an org-scoped prefix', () => {
  it('accepts one segment or an org/kind pair', () => {
    expect(() => assertSafeKey('logos', 'a.png')).not.toThrow();
    expect(() => assertSafeKey(`${ORG}/logos`, 'a.png')).not.toThrow();
  });

  it.each([
    '../logos',
    `${ORG}/..`,
    `${ORG}/../x`,
    `${ORG}/logos/extra`,
    `/${ORG}`,
    `${ORG}//logos`,
    `${ORG}\\logos`,
    `${ORG}/lo\0gos`,
    '',
  ])('rejects the prefix %j', (prefix) => {
    expect(() => assertSafeKey(prefix, 'a.png')).toThrow();
  });
});
