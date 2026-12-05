import { describe, it, expect, vi, beforeEach } from 'vitest';
import { describeSqlite, useFreshSqlite } from '../../adapters/db/__tests__/sqliteHarness';

/**
 * The QuickBooks adapter and the daily post against a real migrated SQLite database and a fake Intuit:
 * the same day posted twice makes one entry, an expired token is refreshed and the call repeated, a failed
 * day is logged and retried next run, a posted day is never sent again, and tokens are stored encrypted.
 */
const state = vi.hoisted(() => ({ adapter: null as unknown, summary: null as unknown }));
vi.mock('../database', () => ({ default: { getAdapter: () => state.adapter } }));
vi.mock('../journal', async (orig) => ({
  ...(await orig<typeof import('../journal')>()),
  buildDailySummary: async () => state.summary,
}));

process.env.CREDENTIALS_KEY = 'test-credentials-key-for-quickbooks';

const { QuickBooksOnline, QboError, loadConnection, saveConnection } = await import('../../accounting/QuickBooksOnline');
const { suggestMappings } = await import('../../accounting/qboPrefill');
const { postPendingDays } = await import('../qboSync');
const { runWithOrg, DEFAULT_ORG_ID } = await import('../orgContext');

const REALM = '9341455555555';
const NOON = Date.parse('2026-01-16T12:00:00Z');

interface Fake {
  http: (url: string, init: RequestInit) => Promise<Response>;
  entries: Map<string, unknown>;
  requests: string[];
  requestIds: string[];
  /** Access tokens Intuit still honours. */
  validTokens: Set<string>;
  failPosts: boolean;
  refreshes: number;
  tokenStatus: number;
  tokenError?: string;
}

const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

function fakeIntuit(): Fake {
  const f: Fake = {
    entries: new Map(), requests: [], requestIds: [], validTokens: new Set(['access-1']), failPosts: false, refreshes: 0, tokenStatus: 200,
    http: async (url, init) => {
      const u = new URL(url);
      f.requests.push(`${init.method} ${u.pathname}`);
      if (u.host === 'oauth.platform.intuit.com') {
        if (f.tokenStatus !== 200) return reply(f.tokenStatus, { error: f.tokenError });
        f.refreshes++;
        const token = `access-r${f.refreshes}`;
        f.validTokens.add(token);
        return reply(200, { access_token: token, refresh_token: `refresh-r${f.refreshes}`, expires_in: 3600 });
      }
      const auth = new Headers(init.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
      if (!f.validTokens.has(auth)) return reply(401, {});
      if (u.pathname.endsWith('/query')) {
        const q = u.searchParams.get('query') ?? '';
        const doc = /DocNumber = '([^']+)'/.exec(q)?.[1];
        if (doc) return reply(200, { QueryResponse: f.entries.has(doc) ? { JournalEntry: [{ Id: f.entries.get(doc) }] } : {} });
        return reply(200, { QueryResponse: { Account: [{ Id: '35', Name: 'Sales of Product Income', AccountType: 'Income' }] } });
      }
      if (u.pathname.endsWith('/journalentry')) {
        if (f.failPosts) return reply(400, { Fault: { Error: [{ Message: 'Invalid Reference Id', Detail: 'Account 99 not found' }] } });
        const body = JSON.parse(String(init.body)) as { DocNumber: string };
        f.requestIds.push(u.searchParams.get('requestid') ?? '');
        const id = String(100 + f.entries.size);
        f.entries.set(body.DocNumber, id);
        return reply(200, { JournalEntry: { Id: id } });
      }
      if (u.pathname.includes('/companyinfo/')) return reply(200, { CompanyInfo: { CompanyName: 'Hope Thrift' } });
      return reply(404, {});
    },
  };
  return f;
}

describeSqlite('QuickBooks Online', () => {
  const h = useFreshSqlite();
  let fake: Fake;
  let qbo: InstanceType<typeof QuickBooksOnline>;
  const inOrg = <T>(fn: () => Promise<T>): Promise<T> => runWithOrg(DEFAULT_ORG_ID, fn);

  const summary = (date: string, accountRef: string | null = '35') => ({
    date, debitCents: 1050, creditCents: 1050, unmapped: [],
    lines: [
      { sourceKind: 'tender', sourceId: 'cash', label: 'Tender: cash', side: 'debit', cents: 1050, accountRef },
      { sourceKind: 'revenue', sourceId: null, label: 'Sales', side: 'credit', cents: 1050, accountRef },
    ],
  });

  beforeEach(async () => {
    state.adapter = h.adapter;
    state.summary = summary('2026-01-15');
    fake = fakeIntuit();
    qbo = new QuickBooksOnline(fake.http);
    await inOrg(async () => {
      await saveConnection(
        { provider: 'qbo', credentials: null, realmId: REALM, environment: 'sandbox', connectNonce: null, connectExpiresAt: null, connectedAt: 1 },
        { clientId: 'cid', clientSecret: 'csecret', accessToken: 'access-1', refreshToken: 'refresh-1', accessExpiresAt: Date.now() + 3_600_000 },
      );
    });
  });

  it('posts the same day twice as one journal entry', async () => {
    const first = await inOrg(() => qbo.postDailySummary(summary('2026-01-15') as never));
    const second = await inOrg(() => qbo.postDailySummary(summary('2026-01-15') as never));
    expect(fake.entries.size).toBe(1);
    expect(second.externalRef).toBe(first.externalRef);
    expect(fake.requestIds[0]).toMatch(/^sp-[0-9a-f]{32}-20260115$/);
    expect(fake.requestIds[0].length).toBeLessThanOrEqual(50);
  });

  it('refreshes an expired token on a 401, repeats the call and keeps the new tokens encrypted', async () => {
    fake.validTokens.clear();
    const result = await inOrg(() => qbo.testConnection());
    expect(result).toEqual({ ok: true, message: 'Connected to Hope Thrift.' });
    expect(fake.refreshes).toBe(1);
    const raw = (await h.adapter.getAccountingConnection('qbo'))?.credentials ?? '';
    expect(raw).not.toContain('access-r1');
    expect(raw).not.toContain('refresh-r1');
    expect(raw).not.toContain('csecret');
    const { secrets } = await inOrg(() => loadConnection());
    expect(secrets?.refreshToken).toBe('refresh-r1');
  });

  it('says to connect again when the refresh token is refused', async () => {
    fake.validTokens.clear();
    fake.tokenStatus = 400;
    fake.tokenError = 'invalid_grant';
    const result = await inOrg(() => qbo.testConnection());
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Connect again/);
  });

  it('refuses to post a day with an unmapped source', async () => {
    await expect(inOrg(() => qbo.postDailySummary(summary('2026-01-15', null) as never))).rejects.toThrow(/no QuickBooks account/);
    expect(fake.entries.size).toBe(0);
  });

  it('exchanges a code and explains a rejected redirect URI or bad keys', async () => {
    await inOrg(() => qbo.exchangeCode('code-1', REALM, 'https://shop.example/cb'));
    expect(fake.refreshes).toBe(1);

    fake.tokenStatus = 400;
    fake.tokenError = 'invalid_grant';
    await expect(inOrg(() => qbo.exchangeCode('code-2', REALM, 'https://shop.example/cb'))).rejects.toThrow(/redirect URI in your Intuit app does not match https:\/\/shop.example\/cb/);
    fake.tokenStatus = 401;
    fake.tokenError = 'invalid_client';
    await expect(inOrg(() => qbo.exchangeCode('code-3', REALM, 'https://shop.example/cb'))).rejects.toThrow(/client id or secret/);
    await expect(inOrg(() => qbo.exchangeCode('code-4', 'bad realm', 'https://shop.example/cb'))).rejects.toBeInstanceOf(QboError);
  });

  it('reads the chart of accounts and suggests mappings from it', async () => {
    const accounts = await inOrg(() => qbo.chartOfAccounts());
    expect(accounts).toEqual([{ id: '35', name: 'Sales of Product Income', type: 'Income', subType: '' }]);
    expect(suggestMappings(accounts, ['revenue', 'tax'])).toEqual({ revenue: '35' });
  });

  describe('the daily post', () => {
    it('posts yesterday in the org time zone once, then not again', async () => {
      expect(await inOrg(() => postPendingDays(NOON, qbo))).toBe(1);
      expect(await inOrg(() => postPendingDays(NOON, qbo))).toBe(0);
      expect(fake.entries.size).toBe(1);
      const [row] = await h.adapter.listAccountingSyncs('qbo');
      expect(row).toMatchObject({ businessDate: '2026-01-15', status: 'posted', externalRef: '100' });
    });

    it('logs a failure and retries that day on the next run', async () => {
      fake.failPosts = true;
      expect(await inOrg(() => postPendingDays(NOON, qbo))).toBe(0);
      const [failed] = await h.adapter.listAccountingSyncs('qbo');
      expect(failed.status).toBe('failed');
      expect(failed.error).toMatch(/Account 99 not found/);

      fake.failPosts = false;
      state.summary = summary('2026-01-15');
      expect(await inOrg(() => postPendingDays(NOON + 24 * 3_600_000, qbo))).toBe(2);
      const dates = (await h.adapter.listAccountingSyncs('qbo')).map((s) => `${s.businessDate}:${s.status}`);
      expect(dates).toEqual(['2026-01-15:posted', '2026-01-16:posted']);
    });

    it('does nothing for an org that has not connected', async () => {
      await h.adapter.deleteAccountingConnection('qbo');
      expect(await inOrg(() => postPendingDays(NOON, qbo))).toBe(0);
      expect(fake.requests).toEqual([]);
    });

    it('records an empty day as posted without calling Intuit', async () => {
      state.summary = { date: '2026-01-15', lines: [], debitCents: 0, creditCents: 0, unmapped: [] };
      expect(await inOrg(() => postPendingDays(NOON, qbo))).toBe(1);
      expect(fake.requests).toEqual([]);
    });
  });

  it('spends a connect nonce once and not after it expires', async () => {
    const base = { provider: 'qbo', credentials: null, realmId: null, environment: 'production' as const, connectedAt: null };
    await h.adapter.saveAccountingConnection({ ...base, connectNonce: 'n1', connectExpiresAt: 2000 });
    expect(await h.adapter.consumeConnectNonce('qbo', 'n1', 1000)).toBe(true);
    expect(await h.adapter.consumeConnectNonce('qbo', 'n1', 1000)).toBe(false);
    await h.adapter.saveAccountingConnection({ ...base, connectNonce: 'n2', connectExpiresAt: 500 });
    expect(await h.adapter.consumeConnectNonce('qbo', 'n2', 1000)).toBe(false);
  });
});
