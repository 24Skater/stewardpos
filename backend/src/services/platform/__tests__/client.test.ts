import { describe, it, expect } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { PlatformClient, PlatformUnavailableError } from '../client';
import { isValidSlug } from '../domain';

const CONSOLE = 'https://console.example.test';
const ORG = '33333333-3333-4333-8333-333333333333';

async function consoleWith(
  claimsOrg: string,
  issuer = CONSOLE,
  extra: { now?: () => number; down?: () => boolean } = {},
) {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' };
  const token = await new SignJWT({ org: { id: claimsOrg, slug: 'grace', status: 'ACTIVE' }, entitlements: { pos: { state: 'ACTIVE', limits: {}, expiresAt: null } } })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
    .setIssuer(issuer)
    .setAudience('steward-apps')
    .setExpirationTime('5m')
    .sign(privateKey);
  const fetch = (async (url: string) => {
    if (extra.down?.()) throw new Error('console unreachable');
    return String(url).endsWith('jwks.json')
      ? new Response(JSON.stringify({ keys: [jwk] }))
      : new Response(JSON.stringify({ token, issuer: 'https://attacker.example.test' }));
  }) as typeof globalThis.fetch;
  return new PlatformClient({ consoleUrl: `${CONSOLE}/`, serviceToken: 'stw_svc_pos_x', fetch, now: extra.now });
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

describe('PlatformClient maxStaleMs', () => {
  const FIFTEEN_MIN = 15 * 60 * 1000;
  const outage = async () => {
    let time = Date.now();
    let down = false;
    const client = await consoleWith(ORG, CONSOLE, { now: () => time, down: () => down });
    await client.getState(ORG, 'pos');
    down = true;
    return { client, advance: (ms: number) => (time += ms) };
  };

  it('serves a cached answer during an outage while it is younger than the cap', async () => {
    const { client, advance } = await outage();
    advance(5 * 60 * 1000);

    expect(await client.getState(ORG, 'pos', { maxStaleMs: FIFTEEN_MIN })).toBe('ACTIVE');
  });

  it('throws PlatformUnavailableError once the cached answer is older than the cap', async () => {
    const { client, advance } = await outage();
    advance(20 * 60 * 1000);

    await expect(client.getState(ORG, 'pos', { maxStaleMs: FIFTEEN_MIN })).rejects.toBeInstanceOf(PlatformUnavailableError);
  });

  it('still serves the same stale answer to callers without a cap (request path unchanged)', async () => {
    const { client, advance } = await outage();
    advance(20 * 60 * 1000);

    expect(await client.getState(ORG, 'pos')).toBe('ACTIVE');
  });
});

describe('slug rule', () => {
  it('is the console\'s: a letter first, 2 to 31 of a-z, 0-9 and hyphen', () => {
    for (const ok of ['gr', 'grace', 'grace-2', 'a'.padEnd(31, 'b')]) expect(isValidSlug(ok)).toBe(true);
    for (const bad of ['g', '2grace', '-grace', 'Grace', 'gr_ace', 'a'.padEnd(32, 'b')]) expect(isValidSlug(bad)).toBe(false);
  });
});
