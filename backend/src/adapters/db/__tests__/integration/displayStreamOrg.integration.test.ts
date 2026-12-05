import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { connect, tag, type Harness } from './harness';
import { PostgresAdapter } from '../../PostgresAdapter';
import { runWithOrg } from '../../../../services/orgContext';

/**
 * T-53: a display stream's sync timer carries the display's org. While org A writes its own register's
 * cart, a stream for org B's display re-reads only org B's display_states, over two ticks.
 */
const ORG_A = '00000000-0000-4000-8000-0000000053a1';
const ORG_B = '00000000-0000-4000-8000-0000000053b2';
const mark = tag();

let h: Harness;
let app: PostgresAdapter;
const regs: Record<string, string> = {};
const reads: Array<{ registerId: string; found: boolean }> = [];

// The hub reaches the adapter through this module; hand it the app-role adapter and record every read.
vi.mock('../../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getDisplayState: async (registerId: string) => {
        const row = await app.getDisplayState(registerId);
        reads.push({ registerId, found: row !== null });
        return row;
      },
      saveDisplayState: (p: Parameters<PostgresAdapter['saveDisplayState']>[0]) => app.saveDisplayState(p),
    }),
  },
}));

const { subscribe, setCart, EMPTY_VIEW } = await import('../../../../services/displayHub');

beforeAll(async () => {
  h = await connect();
  app = new PostgresAdapter({
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER ?? 'stewardpos_app',
    password: process.env.DB_PASSWORD ?? 'stewardpos_app',
  });
  for (const [i, orgId] of [ORG_A, ORG_B].entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
    h.actAs(orgId);
    const loc = await h.query("INSERT INTO locations (name, slug) VALUES ('L', $1) RETURNING id", [`${mark}-${i}`]);
    const reg = await h.query(
      "INSERT INTO registers (location_id, name, register_number, display_code) VALUES ($1, 'R', 1, $2) RETURNING id",
      [loc.rows[0].id, `T53${i}`]
    );
    regs[orgId] = String(reg.rows[0].id);
  }
}, 30_000);

afterAll(async () => {
  for (const table of ['display_states', 'registers', 'locations']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [[ORG_A, ORG_B]]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [[ORG_A, ORG_B]]);
  await Promise.all([h.close(), app.close()]);
});

describe('display stream sync timer', () => {
  it("re-reads only the display's own org over two ticks while another org writes", async () => {
    const pushes: unknown[] = [];
    let ticks = 0;
    const done = new Promise<void>((resolve) => {
      void runWithOrg(ORG_B, async () => {
        const { refresh, unsubscribe } = await subscribe(regs[ORG_B], {
          displayId: 'dB', isTouch: false, push: (s) => pushes.push(s), close: () => undefined,
        });
        const timer = setInterval(() => {
          void refresh().then(() => {
            if (++ticks === 2) {
              clearInterval(timer);
              unsubscribe();
              resolve();
            }
          });
        }, 20);
      });
    });
    await runWithOrg(ORG_A, () => setCart(regs[ORG_A], {
      view: { ...EMPTY_VIEW, lines: [{ name: 'x', options: [], quantity: 1, unitPriceCents: 100, totalCents: 100 }], subtotalCents: 100, totalCents: 100 },
      prompt: null, paymentStatus: 'cart', baseCents: 100, requestedAt: Date.now(),
    }));
    await done;

    expect(reads.length).toBeGreaterThanOrEqual(3);
    expect(reads.every((r) => r.registerId === regs[ORG_B] && !r.found)).toBe(true);
    // Only the connect-time idle snapshot: org A's cart never reached org B's stream.
    expect(pushes).toHaveLength(1);
  });
});
