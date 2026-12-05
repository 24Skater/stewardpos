import { describe, it, expect, vi, afterEach } from 'vitest';

const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock('../../../utils/logger', () => ({ default: logger }));

const { default: config } = await import('../../../config');
const { platformClient, resetPlatformClient, getGraceUntil } = await import('../entitlements');
const { PlatformClient } = await import('../client');

const ORG = '11111111-1111-4111-8111-111111111111';
const original = { ...config.platform };

afterEach(() => {
  Object.assign(config.platform, original);
  resetPlatformClient(undefined);
  vi.clearAllMocks();
});

describe('platformClient', () => {
  it('is null on a standalone install', () => {
    Object.assign(config.platform, { consoleUrl: undefined, serviceToken: undefined });
    expect(platformClient()).toBeNull();
  });

  it('builds one client from config and sends its errors and warnings to the logger', () => {
    Object.assign(config.platform, { consoleUrl: 'https://console.test', serviceToken: 'stw_svc_pos_secret' });
    const client = platformClient();
    expect(client).toBeInstanceOf(PlatformClient);
    expect(platformClient()).toBe(client);

    const hooks = client as unknown as { onError: (m: string) => void; onWarning: (m: string) => void };
    hooks.onError('refused');
    hooks.onWarning('unreachable');
    expect(logger.error).toHaveBeenCalledWith('[entitlements] refused', undefined);
    expect(logger.warn).toHaveBeenCalledWith('[entitlements] unreachable', undefined);
  });
});

describe('getGraceUntil', () => {
  it('is null on a standalone install', async () => {
    resetPlatformClient(null);
    expect(await getGraceUntil(ORG)).toBeNull();
  });

  it('returns the grace end while the console is unreachable, and null with nothing to warn about', async () => {
    const getStatus = vi.fn().mockResolvedValueOnce({ state: 'ACTIVE', graceUntil: 1_800_000_000_000 })
      .mockResolvedValueOnce({ state: 'ACTIVE', graceUntil: null })
      .mockResolvedValueOnce(undefined);
    resetPlatformClient({ getStatus } as never);
    expect(await getGraceUntil(ORG)).toBe(1_800_000_000_000);
    expect(await getGraceUntil(ORG)).toBeNull();
    expect(await getGraceUntil(ORG)).toBeNull();
    expect(getStatus).toHaveBeenCalledWith(ORG, 'pos');
  });

  it('is null when the console is down and nothing is cached', async () => {
    resetPlatformClient({ getStatus: vi.fn().mockRejectedValue(new Error('down')) } as never);
    expect(await getGraceUntil(ORG)).toBeNull();
  });
});
