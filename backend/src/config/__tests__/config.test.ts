import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Configuration, as the process actually builds it at boot.
 *
 * This module validates on import and calls `process.exit(1)` on failure, which
 * is the right behaviour — a server that boots with a weak JWT secret is worse
 * than one that refuses to boot — but it means the only way to test it is to
 * re-import it under different environments with `process.exit` intercepted.
 *
 * The property that matters most: a deployment cannot start with a signing
 * secret short enough to brute force, and cannot start with nothing set at all.
 */
const GOOD_SECRET = 'a'.repeat(32);

/** Load a fresh copy of the config module under the given environment. */
async function loadConfig(env: Record<string, string | undefined>) {
  vi.resetModules();
  // SQLite unless a test asks for Postgres, which would otherwise demand a full set of DB_* variables.
  for (const [key, value] of Object.entries({ DB_ADAPTER: 'sqlite', ...env })) {
    if (value === undefined) vi.stubEnv(key, '');
    else vi.stubEnv(key, value);
  }
  const module = await import('../index');
  return module.default;
}

let exitCalls: number[];

beforeEach(() => {
  exitCalls = [];
  // Throwing rather than exiting: a real `process.exit` would take the test
  // runner down with it, and swallowing it would let a failed load look valid.
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCalls.push(code ?? 0);
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('a valid environment', () => {
  it('builds', async () => {
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET });

    expect(config.jwt.secret).toBe(GOOD_SECRET);
  });

  it('reads the database settings through', async () => {
    const config = await loadConfig({
      JWT_SECRET: GOOD_SECRET,
      DB_ADAPTER: 'postgres',
      DB_HOST: 'db.internal',
      DB_PORT: '6000',
      DB_NAME: 'shop',
      ...ROLES,
    });

    expect(config.database).toMatchObject({ host: 'db.internal', port: 6000, name: 'shop' });
  });

  it('coerces numeric environment values, which arrive as strings', async () => {
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET, PORT: '4000' });

    expect(config.port).toBe(4000);
  });
});

const ROLES = {
  DB_USER: 'shop_app',
  DB_PASSWORD: 'app-password',
  DB_OWNER_USER: 'shop_owner',
  DB_OWNER_PASSWORD: 'owner-password',
  DB_SYSTEM_USER: 'shop_system',
  DB_SYSTEM_PASSWORD: 'system-password',
};
const POSTGRES = { JWT_SECRET: GOOD_SECRET, DB_ADAPTER: 'postgres', DB_HOST: 'db.internal', DB_NAME: 'shop' };

describe('database roles', () => {
  it('reads the owner and system roles through', async () => {
    const config = await loadConfig({ ...POSTGRES, ...ROLES });

    expect(config.database).toMatchObject({ user: 'shop_app', ownerUser: 'shop_owner', systemUser: 'shop_system' });
  });

  it('refuses to start when the owner and app users are the same, naming both variables', async () => {
    await expect(loadConfig({ ...POSTGRES, ...ROLES, DB_OWNER_USER: 'shop_app' })).rejects.toThrow(/process.exit/);

    expect(exitCalls).toEqual([1]);
    const printed = vi.mocked(console.error).mock.calls.flat().join('\n');
    expect(printed).toMatch(/DB_OWNER_USER and DB_USER must be different/);
  });

  it('refuses to start without an app password', async () => {
    await expect(loadConfig({ ...POSTGRES, ...ROLES, DB_PASSWORD: '' })).rejects.toThrow(/process.exit/);

    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toMatch(/DB_PASSWORD/);
  });

  it('starts without owner credentials, which the entrypoint strips from the running server', async () => {
    const config = await loadConfig({ ...POSTGRES, ...ROLES, DB_OWNER_USER: '', DB_OWNER_PASSWORD: '' });

    expect(config.database.user).toBe('shop_app');
  });

  it('refuses the same role for the app and the system user', async () => {
    await expect(loadConfig({ ...POSTGRES, ...ROLES, DB_SYSTEM_USER: 'shop_app' })).rejects.toThrow(/process.exit/);
  });

  it('refuses a role name that is not a plain identifier', async () => {
    await expect(loadConfig({ ...POSTGRES, ...ROLES, DB_USER: 'app"; DROP' })).rejects.toThrow(/process.exit/);
  });

  it.each(['DB_HOST', 'DB_NAME'])('refuses Postgres without %s, which the driver would otherwise default silently', async (name) => {
    await expect(loadConfig({ ...POSTGRES, ...ROLES, [name]: '' })).rejects.toThrow(/process.exit/);

    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toContain(name);
  });

  it('needs none of this on SQLite', async () => {
    const config = await loadConfig({
      JWT_SECRET: GOOD_SECRET,
      DB_ADAPTER: 'sqlite',
      DB_HOST: 'ignored',
      DB_OWNER_USER: '',
      DB_SYSTEM_USER: '',
    });

    expect(config.database.adapter).toBe('sqlite');
  });
});

describe('the JWT secret', () => {
  it('refuses to start with a secret shorter than 32 characters', async () => {
    // A server that boots with a guessable signing secret is worse than one
    // that refuses to boot: every token it ever issues is forgeable.
    await expect(loadConfig({ JWT_SECRET: 'short' })).rejects.toThrow(/process.exit/);
    expect(exitCalls).toEqual([1]);
  });

  it('refuses to start with no secret at all', async () => {
    await expect(loadConfig({ JWT_SECRET: '' })).rejects.toThrow(/process.exit/);
  });

  it('accepts exactly 32 characters', async () => {
    const config = await loadConfig({ JWT_SECRET: 'b'.repeat(32) });

    expect(config.jwt.secret).toHaveLength(32);
  });
});

describe('rate limiting defaults', () => {
  it('allows enough requests for a real trading day', async () => {
    // Measured against the app: opening the register costs ~24 calls and each
    // sale adds ~3. The old default of 100 meant roughly 25 sales per
    // quarter-hour for an entire store, since every till shares one public IP.
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET });

    expect(config.rateLimit.maxRequests).toBeGreaterThanOrEqual(3000);
  });

  it('keeps the sign-in limit tight', async () => {
    // Failed sign-ins are the thing worth throttling hard; ordinary traffic is
    // not.
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET });

    expect(config.rateLimit.maxLoginAttempts).toBeLessThanOrEqual(20);
  });

  it('is overridable', async () => {
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET, RATE_LIMIT_MAX_REQUESTS: '500' });

    expect(config.rateLimit.maxRequests).toBe(500);
  });
});

describe('trustProxy', () => {
  it('defaults to trusting nothing', async () => {
    // Trusting `X-Forwarded-For` when nothing sets it lets any client spoof its
    // address and bypass every limit. The opposite mistake — not trusting a
    // real proxy — merely makes the whole internet share one bucket, which is
    // recoverable.
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET });

    expect(config.trustProxy).toBe(0);
  });

  it('takes the number of proxies actually in front', async () => {
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET, TRUST_PROXY: '1' });

    expect(config.trustProxy).toBe(1);
  });

  it('refuses a negative value', async () => {
    await expect(loadConfig({ JWT_SECRET: GOOD_SECRET, TRUST_PROXY: '-1' })).rejects.toThrow();
  });
});

describe('adapters', () => {
  it('defaults email to the console adapter', async () => {
    // Which is why the receipt endpoint reports `logged` rather than `sent`
    // until a real adapter is configured.
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET });

    expect(config.email.adapter).toBe('console');
  });

  it('refuses an email adapter it does not implement', async () => {
    await expect(
      loadConfig({ JWT_SECRET: GOOD_SECRET, EMAIL_ADAPTER: 'carrier-pigeon' })
    ).rejects.toThrow();
  });

  it('refuses a database adapter it does not implement', async () => {
    await expect(loadConfig({ JWT_SECRET: GOOD_SECRET, DB_ADAPTER: 'mysql' })).rejects.toThrow();
  });
});

describe('trustProxy when hosted', () => {
  const HOSTED = {
    ...POSTGRES,
    ...ROLES,
    PLATFORM_ROOT_DOMAIN: 'example.test',
    PLATFORM_CONSOLE_URL: 'https://console.example.test',
    PLATFORM_SERVICE_TOKEN: `stw_svc_pos_${'a'.repeat(32)}`,
  };

  it('refuses to start with TRUST_PROXY 0 or unset, naming the variable and the reason', async () => {
    await expect(loadConfig({ ...HOSTED, TRUST_PROXY: '0' })).rejects.toThrow(/process.exit/);
    await expect(loadConfig({ ...HOSTED, TRUST_PROXY: undefined })).rejects.toThrow(/process.exit/);

    const printed = vi.mocked(console.error).mock.calls.flat().join(' ');
    expect(printed).toMatch(/TRUST_PROXY must be set.*shares one rate-limit and gift-card lockout bucket/);
  });

  it('starts with TRUST_PROXY 1', async () => {
    const config = await loadConfig({ ...HOSTED, TRUST_PROXY: '1' });

    expect(config.trustProxy).toBe(1);
  });

  it('leaves a standalone install with TRUST_PROXY 0 alone', async () => {
    const config = await loadConfig({ JWT_SECRET: GOOD_SECRET, TRUST_PROXY: '0' });

    expect(config.trustProxy).toBe(0);
  });
});

describe('trustProxy format', () => {
  it.each(['true', 'loopback', '2abc', '1,10.0.0.0/8'])('refuses %s', async (value) => {
    await expect(loadConfig({ JWT_SECRET: GOOD_SECRET, TRUST_PROXY: value })).rejects.toThrow(/process.exit/);

    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toMatch(/TRUST_PROXY must be a whole number/);
  });

  it('refuses TRUST_PROXY 0 when only PLATFORM_CONSOLE_URL is set', async () => {
    await expect(
      loadConfig({ ...POSTGRES, ...ROLES, PLATFORM_CONSOLE_URL: 'https://console.example.test', TRUST_PROXY: '0' })
    ).rejects.toThrow(/process.exit/);
  });
});
