import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { PlatformClient, PlatformUnavailableError } from '../client';

const ORG = '33333333-3333-4333-8333-333333333333';
const DAY = 24 * 60 * 60 * 1000;

type Mode = 'ok' | 'hang' | 'stall' | 'empty' | 'error' | 401 | 503;

let close: (() => void) | undefined;
afterEach(() => close?.());

/** A real console on 127.0.0.1 that can hang, stall a body, or answer for another organization. */
async function stubConsole() {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' };
  const state = {
    token: 'ok' as Mode,
    jwks: 'ok' as Mode,
    kid: 'k1',
    orgId: ORG,
    pos: 'ACTIVE',
    calls: 0,
    closed: 0,
    now: Date.now(),
  };
  let url = '';

  const answer = async (res: ServerResponse, mode: Mode, body: () => Promise<unknown>) => {
    if (mode === 'hang') return;
    if (mode === 'error') {
      // A body that never ends: only the client can close this one.
      res.on('close', () => (state.closed += 1));
      return void res.writeHead(503).write('{');
    }
    res.writeHead(typeof mode === 'number' ? mode : 200, { 'content-type': 'application/json' });
    if (mode === 'stall') return void res.write('{');
    res.end(JSON.stringify(mode === 'empty' ? {} : await body()));
  };

  const server = createServer((req, res) => {
    if (req.url === '/.well-known/jwks.json') return void answer(res, state.jwks, async () => ({ keys: [jwk] }));
    state.calls += 1;
    void answer(res, state.token, async () => ({
      token: await new SignJWT({
        org: { id: state.orgId, slug: 'grace', status: 'ACTIVE' },
        entitlements: { pos: { state: state.pos, limits: {}, expiresAt: null } },
      })
        .setProtectedHeader({ alg: 'EdDSA', kid: state.kid })
        .setIssuer(url)
        .setAudience('steward-apps')
        .setExpirationTime(Math.floor(state.now / 1000) + 300)
        .sign(privateKey),
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => {
    server.closeAllConnections();
    server.close();
  };

  const client = new PlatformClient({
    consoleUrl: url,
    serviceToken: 'stw_svc_pos_x',
    now: () => state.now,
    requestTimeoutMs: 200,
  });
  return { state, client };
}

const strict = { strict: true };

describe('a console that hangs', () => {
  it('is not asked again for 30 seconds, with nothing cached', async () => {
    const { state, client } = await stubConsole();
    state.token = 'hang';

    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
    state.now += 29_000;
    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
    expect(state.calls).toBe(1);

    state.now += 2_000;
    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
    expect(state.calls).toBe(2);
  });

  it('serves the last sync at once, with the outage rule still counted from it', async () => {
    const { state, client } = await stubConsole();
    const synced = state.now;
    await client.getState(ORG, 'pos');
    state.token = 'hang';
    state.now += 31 * DAY;

    for (let i = 0; i < 2; i++) {
      expect(await client.getStatus(ORG, 'pos')).toEqual({ state: 'ACTIVE', graceUntil: synced + 44 * DAY });
    }
    expect(state.calls).toBe(2);
  });

  it('never turns a cached refusal into access', async () => {
    const { state, client } = await stubConsole();
    state.pos = 'REVOKED';
    await client.getState(ORG, 'pos');
    state.token = 'hang';

    for (const later of [2 * 60_000, 400 * DAY]) {
      state.now += later;
      expect(await client.getState(ORG, 'pos')).toBe('REVOKED');
    }
  });

  it('keeps a refusal a refusal while it is not asked again', async () => {
    const { state, client } = await stubConsole();
    await client.getState(ORG, 'pos');
    state.token = 401;
    state.now += 61_000;
    await client.getState(ORG, 'pos');
    state.token = 'ok';

    await expect(client.getState(ORG, 'pos', strict)).rejects.toThrow(PlatformUnavailableError);
    expect(state.calls).toBe(2);
  });
});

describe('a body that stalls after the headers', () => {
  it('is cut off by the request timeout', async () => {
    const { state, client } = await stubConsole();
    state.token = 'stall';

    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
  }, 2_000);

  it('from the key endpoint leaves the keys already held in use', async () => {
    const { state, client } = await stubConsole();
    await client.getState(ORG, 'pos');
    state.jwks = 'stall';
    state.pos = 'READ_ONLY';
    state.now += 25 * 60 * 60 * 1000;

    expect(await client.getState(ORG, 'pos', strict)).toBe('READ_ONLY');
  }, 2_000);
});

describe('keys that cannot be refetched for a new key id', () => {
  it('count as an outage, not as a refusal', async () => {
    const { state, client } = await stubConsole();
    await client.getState(ORG, 'pos');
    state.kid = 'k2';
    state.jwks = 503;
    state.now += 31 * DAY;

    expect((await client.getStatus(ORG, 'pos'))?.graceUntil).not.toBeNull();
  });
});

describe('a validly signed token for another organization', () => {
  it('is refused when nothing is cached', async () => {
    const { state, client } = await stubConsole();
    state.orgId = randomUUID();

    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
  });

  it('does not replace a cached refusal', async () => {
    const { state, client } = await stubConsole();
    state.pos = 'REVOKED';
    await client.getState(ORG, 'pos');
    state.orgId = randomUUID();
    state.pos = 'ACTIVE';
    state.now += 61_000;

    expect(await client.getState(ORG, 'pos')).toBe('REVOKED');
  });
});

describe('a key endpoint that answers 200 without keys', () => {
  it('leaves the keys already held in use', async () => {
    const { state, client } = await stubConsole();
    await client.getState(ORG, 'pos');
    state.jwks = 'empty';
    state.pos = 'READ_ONLY';
    state.now += 25 * 60 * 60 * 1000;

    expect(await client.getState(ORG, 'pos', strict)).toBe('READ_ONLY');
  });

  it('counts as an outage for a new key id', async () => {
    const { state, client } = await stubConsole();
    await client.getState(ORG, 'pos');
    state.kid = 'k2';
    state.jwks = 'empty';
    // Inside the 24h key cache, so only the new key id forces the refetch. A refusal would make this throw.
    state.now += 61_000;

    expect(await client.getState(ORG, 'pos', strict)).toBe('ACTIVE');
  });

  it('is asked again at the next refresh when no keys are held', async () => {
    const { state, client } = await stubConsole();
    state.jwks = 'empty';
    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
    state.jwks = 'ok';
    state.now += 31_000;

    expect(await client.getState(ORG, 'pos')).toBe('ACTIVE');
  });
});

describe('an error answer', () => {
  it('does not leave its connection open', async () => {
    const { state, client } = await stubConsole();
    state.token = 'error';

    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
    await vi.waitFor(() => expect(state.closed).toBe(1));
  });
});

describe('a failure for one organization', () => {
  it('does not hold back another', async () => {
    const { state, client } = await stubConsole();
    state.token = 'error';
    await expect(client.getState(ORG, 'pos')).rejects.toThrow(PlatformUnavailableError);
    state.token = 'ok';
    state.orgId = randomUUID();

    expect(await client.getState(state.orgId, 'pos')).toBe('ACTIVE');
  });
});
