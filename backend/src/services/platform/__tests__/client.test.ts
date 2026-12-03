import { describe, it, expect } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { PlatformClient, PlatformUnavailableError } from '../client';
import { isValidSlug } from '../domain';

const CONSOLE = 'https://console.example.test';
const ORG = '33333333-3333-4333-8333-333333333333';

type Pos = Record<string, unknown>;
interface ConsoleOptions {
  now?: () => number;
  down?: () => boolean;
  /** A non-200 status the console answers with. */
  status?: () => number | undefined;
  pos?: Pos | (() => Pos);
  graceDays?: number;
  onError?: (message: string) => void;
}

async function consoleWith(claimsOrg: string | (() => string), issuer = CONSOLE, extra: ConsoleOptions = {}) {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' };
  const sign = () => {
    const pos = typeof extra.pos === 'function' ? extra.pos() : (extra.pos ?? { state: 'ACTIVE', limits: {}, expiresAt: null });
    return new SignJWT({ org: { id: typeof claimsOrg === 'function' ? claimsOrg() : claimsOrg, slug: 'grace', status: 'ACTIVE' }, entitlements: { pos } })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience('steward-apps')
      .setExpirationTime('5m')
      .sign(privateKey);
  };
  const fetch = (async (url: string) => {
    if (extra.down?.()) throw new Error('console unreachable');
    if (String(url).endsWith('jwks.json')) return new Response(JSON.stringify({ keys: [jwk] }));
    const status = extra.status?.();
    if (status) return new Response('{}', { status });
    return new Response(JSON.stringify({ token: await sign(), issuer: 'https://attacker.example.test' }));
  }) as typeof globalThis.fetch;
  return new PlatformClient({
    consoleUrl: `${CONSOLE}/`,
    serviceToken: 'stw_svc_pos_x',
    fetch,
    now: extra.now,
    entitlementGraceDays: extra.graceDays,
    onError: extra.onError,
  });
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

describe('PlatformClient console outage', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const SECS = (ms: number) => Math.floor(ms / 1000);
  const T0 = Date.UTC(2026, 0, 1);
  const NO_DEADLINE = { state: 'ACTIVE', limits: {}, expiresAt: null };
  const until = (ms: number, state = 'ACTIVE') => ({ state, limits: {}, expiresAt: SECS(ms) });

  const outage = async (pos: Pos = NO_DEADLINE, graceDays?: number) => {
    let time = T0;
    let down = false;
    const client = await consoleWith(ORG, CONSOLE, { now: () => time, down: () => down, pos, graceDays });
    await client.getStatus(ORG, 'pos');
    down = true;
    return { client, setNow: (ms: number) => (time = ms), goUp: () => (down = false) };
  };

  describe('with no deadline from the console (paid through unknown: last sync + 30 days)', () => {
    it('stays ACTIVE with no banner for the first month', async () => {
      const { client, setNow } = await outage();
      setNow(T0 + 29 * DAY);

      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'ACTIVE', graceUntil: null });
    });

    it('stays ACTIVE inside the grace, with the date access continues until', async () => {
      const { client, setNow } = await outage();
      setNow(T0 + 31 * DAY);

      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'ACTIVE', graceUntil: T0 + 44 * DAY });
    });

    it('becomes READ_ONLY after the grace, never REVOKED', async () => {
      const { client, setNow } = await outage();
      setNow(T0 + 45 * DAY);

      expect(await client.getState(ORG, 'pos')).toBe('READ_ONLY');
    });

    it('honours a configured grace length', async () => {
      const { client, setNow } = await outage(NO_DEADLINE, 3);
      setNow(T0 + 34 * DAY);

      expect(await client.getState(ORG, 'pos')).toBe('READ_ONLY');
    });
  });

  describe('with an expiresAt from the console (a hard deadline: trial end, failed-payment grace, cancel at period end)', () => {
    it.each([
      ['ACTIVE (trial or cancelling)', 'ACTIVE'],
      ['GRACE (payment failed)', 'GRACE'],
    ])('%s: ACTIVE before it, READ_ONLY right after, with no added grace or banner', async (_label, state) => {
      const { client, setNow } = await outage(until(T0 + 10 * DAY, state));

      setNow(T0 + 10 * DAY - 1000);
      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'ACTIVE', graceUntil: null });
      setNow(T0 + 10 * DAY + 1000);
      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'READ_ONLY', graceUntil: null });
      setNow(T0 + 11 * DAY);
      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'READ_ONLY', graceUntil: null });
    });

    it('is READ_ONLY at once when expiresAt was already past at sync time', async () => {
      const { client, setNow } = await outage(until(T0 - DAY));
      setNow(T0 + 5 * 60 * 1000);

      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'READ_ONLY', graceUntil: null });
    });
  });

  it('keeps REVOKED and READ_ONLY as last synced', async () => {
    for (const state of ['REVOKED', 'READ_ONLY']) {
      const { client, setNow } = await outage({ state, limits: {}, expiresAt: null });
      setNow(T0 + 400 * DAY);
      expect(await client.getState(ORG, 'pos')).toBe(state);
    }
  });

  it('lets a successful sync win at once, on one client', async () => {
    let pos: Pos = until(T0 + 10 * DAY);
    let time = T0;
    let down = false;
    const client = await consoleWith(ORG, CONSOLE, { now: () => time, down: () => down, pos: () => pos });
    expect(await client.getState(ORG, 'pos')).toBe('ACTIVE');

    down = true;
    time = T0 + 20 * DAY;
    expect(await client.getState(ORG, 'pos')).toBe('READ_ONLY');

    down = false;
    pos = { state: 'REVOKED', limits: {}, expiresAt: null };
    time += DAY;
    expect(await client.getState(ORG, 'pos')).toBe('REVOKED');
  });

  it('throws only when nothing was ever synced', async () => {
    const client = await consoleWith(ORG, CONSOLE, { down: () => true });
    await expect(client.getState(ORG, 'pos')).rejects.toBeInstanceOf(PlatformUnavailableError);
  });

  it('counts a 5xx as an outage', async () => {
    let time = T0;
    let status: number | undefined;
    const client = await consoleWith(ORG, CONSOLE, { now: () => time, status: () => status });
    await client.getState(ORG, 'pos');
    status = 503;
    time = T0 + 31 * DAY;

    expect((await client.getStatus(ORG, 'pos'))?.graceUntil).toBe(T0 + 44 * DAY);
  });

  describe.each([401, 403, 404])('a definite %i from the console', (code) => {
    const refused = async () => {
      const errors: string[] = [];
      let time = T0;
      let status: number | undefined;
      const client = await consoleWith(ORG, CONSOLE, { now: () => time, status: () => status, onError: (m) => errors.push(m) });
      await client.getState(ORG, 'pos');
      status = code;
      time = T0 + 31 * DAY;
      return { client, errors, setNow: (ms: number) => (time = ms) };
    };

    it('gets no outage grace: requests keep the last state until its paid period ends, then read-only', async () => {
      const { client, setNow } = await refused();

      setNow(T0 + 10 * DAY);
      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'ACTIVE', graceUntil: null });
      setNow(T0 + 31 * DAY);
      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'READ_ONLY', graceUntil: null });
      setNow(T0 + 400 * DAY);
      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'READ_ONLY', graceUntil: null });
    });

    it('makes a strict (job) lookup throw, and logs an error naming the status', async () => {
      const { client, errors } = await refused();

      await expect(client.getState(ORG, 'pos', { strict: true })).rejects.toBeInstanceOf(PlatformUnavailableError);
      expect(errors[0]).toContain(`status ${code}`);
    });

    it('throws on a cold cache like any other failure', async () => {
      const client = await consoleWith(ORG, CONSOLE, { status: () => code });

      await expect(client.getState(ORG, 'pos')).rejects.toBeInstanceOf(PlatformUnavailableError);
    });
  });

  it('treats a token that does not name this org as a refusal, not an outage', async () => {
    let time = T0;
    let org = ORG;
    const client = await consoleWith(() => org, CONSOLE, { now: () => time });
    await client.getState(ORG, 'pos');
    org = '44444444-4444-4444-8444-444444444444';
    time = T0 + 31 * DAY;

    expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'READ_ONLY', graceUntil: null });
    await expect(client.getState(ORG, 'pos', { strict: true })).rejects.toBeInstanceOf(PlatformUnavailableError);
  });
});

describe('slug rule', () => {
  it('is the console\'s: a letter first, 2 to 31 of a-z, 0-9 and hyphen', () => {
    for (const ok of ['gr', 'grace', 'grace-2', 'a'.padEnd(31, 'b')]) expect(isValidSlug(ok)).toBe(true);
    for (const bad of ['g', '2grace', '-grace', 'Grace', 'gr_ace', 'a'.padEnd(32, 'b')]) expect(isValidSlug(bad)).toBe(false);
  });
});
