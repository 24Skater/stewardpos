import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/** Accounting routes with the adapter mocked: permissions, validation, the CSV download and the audit trail. */
const getUserByEmail = vi.fn();
const listAccountMappings = vi.fn();
const setAccountMapping = vi.fn();
const deleteAccountMapping = vi.fn();
const getJournalFacts = vi.fn();
const createAuditLog = vi.fn();
const getSettings = vi.fn();
const listTenderTypes = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail, listAccountMappings, setAccountMapping, deleteAccountMapping, getJournalFacts, createAuditLog, getSettings, listTenderTypes,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const ID = '11111111-1111-4111-8111-111111111111';
const auth = () => ({ Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}` });
const actor = (permissions: Record<string, unknown>) => ({
  id: 'u1', email: 'a@example.com', status: 'active', orgId: '00000000-0000-0000-0000-000000000001', roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Desk', systemRole: 'standard', permissions }],
});
const base = '/api/admin/accounting';
const noon = Date.parse('2026-01-15T17:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  getUserByEmail.mockResolvedValue(actor({ reports: { read: true }, settings: { read: true, write: true } }));
  listAccountMappings.mockResolvedValue([]);
  setAccountMapping.mockResolvedValue({ id: ID, sourceKind: 'tender', sourceId: null, accountRef: '1000' });
  deleteAccountMapping.mockResolvedValue(true);
  getJournalFacts.mockResolvedValue([
    { ts: noon, kind: 'tender', ref: 'cash', cents: 500 },
    { ts: noon, kind: 'revenue', ref: 'Books', cents: 500 },
  ]);
  createAuditLog.mockResolvedValue({});
  getSettings.mockResolvedValue({ timezone: 'UTC' });
  listTenderTypes.mockResolvedValue([]);
});

describe('accounting routes', () => {
  it('lists mappings with reports.read and saves them only with settings.write', async () => {
    expect((await request(app).get(`${base}/mappings`).set(auth())).status).toBe(200);
    const body = { sourceKind: 'tender', sourceId: null, accountRef: '1000' };
    const saved = await request(app).put(`${base}/mappings`).set(auth()).send(body);
    expect(saved.status).toBe(200);
    expect(setAccountMapping).toHaveBeenCalledWith('tender', null, '1000');
    expect(createAuditLog).toHaveBeenCalled();

    getUserByEmail.mockResolvedValue(actor({ reports: { read: true }, settings: { read: true, write: false } }));
    expect((await request(app).put(`${base}/mappings`).set(auth()).send(body)).status).toBe(403);
    expect((await request(app).delete(`${base}/mappings/${ID}`).set(auth())).status).toBe(403);
    getUserByEmail.mockResolvedValue(actor({ reports: { read: false } }));
    expect((await request(app).get(`${base}/summary?from=2026-01-15&to=2026-01-15`).set(auth())).status).toBe(403);
  });

  it('rejects an unknown source kind and a blank account', async () => {
    expect((await request(app).put(`${base}/mappings`).set(auth()).send({ sourceKind: 'nope', sourceId: null, accountRef: 'x' })).status).toBe(400);
    expect((await request(app).put(`${base}/mappings`).set(auth()).send({ sourceKind: 'tip', sourceId: null, accountRef: ' ' })).status).toBe(400);
  });

  it('deletes a mapping and 404s when it is gone', async () => {
    expect((await request(app).delete(`${base}/mappings/${ID}`).set(auth())).status).toBe(200);
    deleteAccountMapping.mockResolvedValue(false);
    expect((await request(app).delete(`${base}/mappings/${ID}`).set(auth())).status).toBe(404);
    expect((await request(app).delete(`${base}/mappings/not-an-id`).set(auth())).status).toBe(400);
  });

  it('summarizes a range with its unmapped sources', async () => {
    const res = await request(app).get(`${base}/summary?from=2026-01-15&to=2026-01-15`).set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.days[0]).toMatchObject({ date: '2026-01-15', debitCents: 500, creditCents: 500 });
    expect(res.body.data.unmapped).toHaveLength(2);
  });

  it('downloads the journal as CSV', async () => {
    const res = await request(app).get(`${base}/journal.csv?from=2026-01-15&to=2026-01-15`).set(auth());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('journal-2026-01-15-to-2026-01-15.csv');
    expect(res.text).toContain('2026-01-15,UNMAPPED,Tender: cash,5.00,');
  });

  it('downloads the QuickBooks, IIF and Xero files and 404s on an unknown format', async () => {
    const qs = '?from=2026-01-15&to=2026-01-15';
    const qbo = await request(app).get(`${base}/journal.qbo${qs}`).set(auth());
    expect(qbo.status).toBe(200);
    expect(qbo.headers['content-disposition']).toContain('journal-qbo-2026-01-15-to-2026-01-15.csv');
    expect(qbo.text).toContain('20260115,01/15/2026,UNMAPPED,5.00,,Tender: cash');
    const iif = await request(app).get(`${base}/journal.iif${qs}`).set(auth());
    expect(iif.headers['content-disposition']).toContain('.iif"');
    expect(iif.text).toContain('TRNS\tGENERAL JOURNAL\t01/15/2026');
    const xero = await request(app).get(`${base}/journal.xero${qs}`).set(auth());
    expect(xero.text).toContain('Daily takings 2026-01-15,15/01/2026,Sales: Books,UNMAPPED,-5.00');
    expect((await request(app).get(`${base}/journal.xls${qs}`).set(auth())).status).toBe(404);
    expect((await request(app).get(`${base}/journal.iif`).set(auth())).status).toBe(400);
    getUserByEmail.mockResolvedValue(actor({ reports: { read: false } }));
    expect((await request(app).get(`${base}/journal.iif${qs}`).set(auth())).status).toBe(403);
  });

  it('validates the range', async () => {
    expect((await request(app).get(`${base}/journal.csv`).set(auth())).status).toBe(400);
    expect((await request(app).get(`${base}/journal.csv?from=2026-01-15&to=2026-01-01`).set(auth())).status).toBe(400);
    expect((await request(app).get(`${base}/journal.csv?from=2025-01-01&to=2026-01-02`).set(auth())).status).toBe(400);
    expect(getJournalFacts).not.toHaveBeenCalled();
  });
});
