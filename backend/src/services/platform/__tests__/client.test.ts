import { describe, it, expect } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { PlatformClient } from '../client';
import { isValidSlug } from '../domain';

const CONSOLE = 'https://console.example.test';
const ORG = '33333333-3333-4333-8333-333333333333';

async function consoleWith(claimsOrg: string, issuer = CONSOLE) {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' };
  const token = await new SignJWT({ org: { id: claimsOrg, slug: 'grace', status: 'ACTIVE' }, entitlements: { pos: { state: 'ACTIVE', limits: {}, expiresAt: null } } })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
    .setIssuer(issuer)
    .setAudience('steward-apps')
    .setExpirationTime('5m')
    .sign(privateKey);
  const fetch = (async (url: string) =>
    String(url).endsWith('jwks.json')
      ? new Response(JSON.stringify({ keys: [jwk] }))
      : new Response(JSON.stringify({ token, issuer: 'https://attacker.example.test' }))) as typeof globalThis.fetch;
  return new PlatformClient({ consoleUrl: `${CONSOLE}/`, serviceToken: 'stw_svc_pos_x', fetch });
}

describe('PlatformClient', () => {
  it("reads the org's entitlement from a token the configured console signed", async () => {
    expect(await (await consoleWith(ORG)).getState(ORG, 'pos')).toBe('ACTIVE');
  });

  it('refuses a token minted for a different organization', async () => {
    const client = await consoleWith('44444444-4444-4444-8444-444444444444');
    await expect(client.getState(ORG, 'pos')).rejects.toThrow(/No cached entitlement|unreachable/);
  });

  it('checks the issuer against the configured console, not the one the response names', async () => {
    const client = await consoleWith(ORG, 'https://attacker.example.test');
    await expect(client.getState(ORG, 'pos')).rejects.toThrow();
  });
});

describe('slug rule', () => {
  it('is the console\'s: a letter first, 2 to 31 of a-z, 0-9 and hyphen', () => {
    for (const ok of ['gr', 'grace', 'grace-2', 'a'.padEnd(31, 'b')]) expect(isValidSlug(ok)).toBe(true);
    for (const bad of ['g', '2grace', '-grace', 'Grace', 'gr_ace', 'a'.padEnd(32, 'b')]) expect(isValidSlug(bad)).toBe(false);
  });
});
