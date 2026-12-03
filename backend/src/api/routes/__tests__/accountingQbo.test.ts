import { it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { describeSqlite, useFreshSqlite } from '../../../adapters/db/__tests__/sqliteHarness';

/**
 * The QuickBooks connect flow over HTTP with a real SQLite database and a fake Intuit: keys are saved
 * without ever coming back, Connect signs a single-use state, the callback connects and pre-fills the
 * mapping, and a replayed, forged or declined callback connects nothing.
 */
const state = vi.hoisted(() => ({ adapter: null as unknown }));
vi.mock('../../../services/database', () => ({ default: { getAdapter: () => state.adapter } }));

process.env.CREDENTIALS_KEY = 'test-credentials-key-for-quickbooks';

const { qboRouter, qboCallbackRouter, qboClient } = await import('../accountingQbo');
const { DEFAULT_ORG_ID, runWithOrg } = await import('../../../services/orgContext');
const { errorHandler } = await import('../../middleware/errorHandler');

const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

describeSqlite('QuickBooks routes', () => {
  const h = useFreshSqlite();
  let tokenStatus = 200;

  const app = express();
  app.use(express.json());
  app.use('/api/admin/accounting/qbo/callback', qboCallbackRouter);
  app.use((req, _res, next) => {
    Object.assign(req, {
      orgId: DEFAULT_ORG_ID,
      user: { id: 'u1', email: 'a@example.com', roleIds: [], roles: [{ id: 'r', name: 'Admin', systemRole: 'admin', permissions: {} }] },
    });
    // Everything after auth runs inside the caller's org, as `authenticate` arranges.
    runWithOrg(DEFAULT_ORG_ID, next);
  });
  app.use('/api/admin/accounting/qbo', qboRouter);
  app.use(errorHandler);

  const base = '/api/admin/accounting/qbo';
  const callback = '/api/admin/accounting/qbo/callback';

  beforeEach(() => {
    state.adapter = h.adapter;
    tokenStatus = 200;
    qboClient.http = async (url) => {
      const u = new URL(url);
      if (u.host === 'oauth.platform.intuit.com') {
        return tokenStatus === 200 ? reply(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3600 }) : reply(tokenStatus, { error: 'invalid_grant' });
      }
      if (u.pathname.endsWith('/query')) {
        return reply(200, { QueryResponse: { Account: [{ Id: '35', Name: 'Sales of Product Income', AccountType: 'Income' }] } });
      }
      return reply(200, { CompanyInfo: { CompanyName: 'Hope Thrift' } });
    };
  });

  const reasonOf = (res: { headers: Record<string, string> }): string => decodeURIComponent(res.headers.location.replace(/\+/g, ' '));

  async function startConnect(): Promise<string> {
    await request(app).put(`${base}/credentials`).send({ clientId: 'cid', clientSecret: 'csecret', environment: 'sandbox' }).expect(200);
    const res = await request(app).post(`${base}/connect`).expect(200);
    const url = new URL(res.body.data.authorizeUrl);
    expect(url.origin + url.pathname).toBe('https://appcenter.intuit.com/connect/oauth2');
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/api\/admin\/accounting\/qbo\/callback$/);
    return url.searchParams.get('state') as string;
  }

  it('shows the redirect URI and never returns the secret', async () => {
    const put = await request(app).put(`${base}/credentials`).send({ clientId: 'cid', clientSecret: 'csecret', environment: 'sandbox' }).expect(200);
    expect(JSON.stringify(put.body)).not.toContain('csecret');
    expect(put.body.data).toMatchObject({ clientId: 'cid', secretSaved: true, connected: false, environment: 'sandbox' });
    expect(put.body.data.redirectUri).toMatch(/\/api\/admin\/accounting\/qbo\/callback$/);
    // A blank secret keeps the stored one.
    await request(app).put(`${base}/credentials`).send({ clientId: 'cid2', clientSecret: '', environment: 'production' }).expect(200);
    expect((await request(app).get(`${base}/status`).expect(200)).body.data).toMatchObject({ clientId: 'cid2', secretSaved: true });
  });

  it('refuses to connect or save without the keys', async () => {
    await request(app).post(`${base}/connect`).expect(400);
    await request(app).put(`${base}/credentials`).send({ clientId: 'cid', environment: 'sandbox' }).expect(400);
    await request(app).put(`${base}/credentials`).send({ clientId: '', clientSecret: 'x', environment: 'sandbox' }).expect(400);
  });

  it('connects on the callback, tests the connection and pre-fills the mapping', async () => {
    const st = await startConnect();
    const res = await request(app).get(callback).query({ code: 'c', realmId: '9341455555555', state: st }).expect(302);
    expect(res.headers.location).toBe('/admin/accounting?qbo=connected');
    expect((await request(app).get(`${base}/status`)).body.data).toMatchObject({ connected: true, realmId: '9341455555555' });
    expect(await h.adapter.listAccountMappings()).toEqual([expect.objectContaining({ sourceKind: 'revenue', accountRef: '35' })]);
    expect((await request(app).post(`${base}/test`)).body.data.ok).toBe(true);
    expect((await request(app).get(`${base}/accounts`)).body.data).toHaveLength(1);
  });

  it('does not overwrite a mapping the shop already chose', async () => {
    await h.adapter.setAccountMapping('revenue', null, '99');
    const st = await startConnect();
    await request(app).get(callback).query({ code: 'c', realmId: '9341455555555', state: st }).expect(302);
    const set = (await request(app).post(`${base}/prefill`).expect(200)).body.data;
    expect(set).toEqual({});
    expect((await h.adapter.listAccountMappings())[0].accountRef).toBe('99');
  });

  it('accepts a state once', async () => {
    const st = await startConnect();
    await request(app).get(callback).query({ code: 'c', realmId: '9341455555555', state: st }).expect(302);
    const again = await request(app).get(callback).query({ code: 'c', realmId: '9341455555555', state: st }).expect(302);
    expect(reasonOf(again)).toMatch(/already used or has expired/);
  });

  it('rejects a forged state and a declined sign-in', async () => {
    const forged = await request(app).get(callback).query({ code: 'c', realmId: '1234', state: 'x.y' }).expect(302);
    expect(reasonOf(forged)).toMatch(/not valid/);
    const st = await startConnect();
    const declined = await request(app).get(callback).query({ error: 'access_denied', state: st }).expect(302);
    expect(reasonOf(declined)).toMatch(/declined/);
    expect((await request(app).get(`${base}/status`)).body.data.connected).toBe(false);
  });

  it('sends the shop back with the fix when Intuit rejects the code', async () => {
    const st = await startConnect();
    tokenStatus = 400;
    const res = await request(app).get(callback).query({ code: 'c', realmId: '9341455555555', state: st }).expect(302);
    expect(reasonOf(res)).toMatch(/redirect URI in your Intuit app does not match/);
    expect((await request(app).get(`${base}/status`)).body.data.connected).toBe(false);
  });

  it('forgets the connection', async () => {
    await startConnect();
    await request(app).delete(`${base}/`).expect(200);
    expect((await request(app).get(`${base}/status`)).body.data).toMatchObject({ clientId: null, connected: false });
  });
});
