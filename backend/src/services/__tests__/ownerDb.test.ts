import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
const end = vi.fn();
const poolConfigs: unknown[] = [];

vi.mock('pg', () => ({
  Pool: class {
    constructor(cfg: unknown) {
      poolConfigs.push(cfg);
    }
    query = query;
    end = end;
  },
}));

const { default: config } = await import('../../config');
const { resetDemoData, ownerPoolConfig } = await import('../ownerDb');

beforeEach(() => {
  query.mockReset().mockResolvedValue({ rows: [] });
  end.mockReset().mockResolvedValue(undefined);
  poolConfigs.length = 0;
  config.database.ownerUser = 'shop_owner';
  config.database.ownerPassword = 'owner-pw';
});

describe('ownerDb', () => {
  it('connects as the owner, not the app role', async () => {
    config.database.user = 'shop_app';

    await resetDemoData();

    expect(poolConfigs[0]).toMatchObject({ user: 'shop_owner', password: 'owner-pw' });
  });

  it('refuses when no owner is configured, rather than falling back to the app role', () => {
    config.database.ownerUser = undefined;

    expect(() => ownerPoolConfig()).toThrow(/DB_OWNER_USER/);
  });

  it('empties the invoice tables before orders so no invoice keeps payments it lost', async () => {
    await resetDemoData();

    const statements = query.mock.calls.map((call) => String(call[0]));
    const invoices = statements.findIndex((s) => s.includes('invoice_payments') && s.includes('invoice_counters'));
    const orders = statements.findIndex((s) => s.includes('TRUNCATE TABLE orders'));
    expect(invoices).toBeGreaterThanOrEqual(0);
    expect(invoices).toBeLessThan(orders);
  });

  it('removes paired displays and their stored sales', async () => {
    await resetDemoData();

    const statements = query.mock.calls.map((call) => String(call[0]));
    expect(statements.some((s) => s.includes('TRUNCATE') && s.includes('display_states') && s.includes('customer_displays'))).toBe(true);
  });

  it('closes its pool even when a statement fails', async () => {
    query.mockRejectedValueOnce(new Error('boom'));

    await expect(resetDemoData()).rejects.toThrow('boom');

    expect(end).toHaveBeenCalled();
  });
});
