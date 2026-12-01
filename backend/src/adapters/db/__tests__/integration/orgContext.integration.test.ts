import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';
import { connect, tag, type Harness } from './harness';
import { orgScopedPool } from '../../orgScopedPool';
import config from '../../../../config';
import db from '../../../../services/database';
import { appPoolConfig } from '../../../../services/dbPools';
import { authenticate } from '../../../../api/middleware/auth';
import { DEFAULT_ORG_ID, OrgContextMissingError, runWithOrg } from '../../../../services/orgContext';
import { claimDueDeliveries, closeSystemPool, findLoginUser, listOrgIds } from '../../../../services/systemDb';
import { runDeliveries } from '../../../../services/webhookDelivery';
import { expireDue } from '../../../../services/giftCards';
import { expireLoyaltyPoints } from '../../../../loyalty';
import { markOverdue } from '../../../../services/invoices';
import { sweepStaleEntries } from '../../../../services/timeClock';

/**
 * T-48: every statement carries an org, and the setting never outlives its transaction.
 *
 * The probe pool has ONE connection, so the request and the read after it are guaranteed to share a
 * backend: if `app.org_id` leaked out of the request's transaction, the second read would see it.
 */
let h: Harness;
let probe: Pool;
const mark = tag();
const email = `${mark}@example.com`;

const SETTING = "SELECT current_setting('app.org_id', true) AS org";

beforeAll(async () => {
  h = await connect();
  probe = new Pool({ ...appPoolConfig(), max: 1 });
  await h.query(
    "INSERT INTO users (email, password_hash, name, status) VALUES ($1, 'x', 'Probe', 'active')",
    [email]
  );
});

afterAll(async () => {
  await h.query('DELETE FROM users WHERE email = $1', [email]);
  await Promise.all([h.close(), probe.end(), db.close(), closeSystemPool()]);
});

function probeApp() {
  const scoped = orgScopedPool(probe);
  const app = express();
  app.get('/probe', authenticate, async (_req, res, next) => {
    try {
      const { rows } = await scoped.query(SETTING);
      res.json({ org: rows[0].org });
    } catch (error) {
      next(error);
    }
  });
  return app;
}

const bearer = (claims: Record<string, unknown>) =>
  `Bearer ${jwt.sign({ id: 'u', email, roleIds: [], ...claims }, config.jwt.secret, { expiresIn: '5m' })}`;

describe('org context', () => {
  it('runs a request handler in its org, and leaves nothing on the pooled connection afterwards', async () => {
    const response = await request(probeApp()).get('/probe').set('Authorization', bearer({ orgId: DEFAULT_ORG_ID }));

    expect(response.status).toBe(200);
    expect(response.body.org).toBe(DEFAULT_ORG_ID);
    const after = await probe.query(SETTING);
    expect(after.rows[0].org || null).toBeNull();
  });

  it('finds the org of a token minted before orgs existed through the system path', async () => {
    const response = await request(probeApp()).get('/probe').set('Authorization', bearer({}));

    expect(response.status).toBe(200);
    expect(response.body.org).toBe(DEFAULT_ORG_ID);
  });

  it('refuses a statement with no org, through both query and connect', async () => {
    const scoped = orgScopedPool(probe);

    await expect(scoped.query('SELECT 1')).rejects.toBeInstanceOf(OrgContextMissingError);
    await expect(scoped.connect()).rejects.toBeInstanceOf(OrgContextMissingError);
    // The adapter wraps it in its own error, but the call still fails rather than reading anything.
    await expect(db.getAdapter().getSettings()).rejects.toThrow();
  });

  it('keeps the setting to the transaction on a checked-out client', async () => {
    const scoped = orgScopedPool(probe);
    const inside = await runWithOrg(DEFAULT_ORG_ID, async () => {
      const client = await scoped.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(SETTING);
        await client.query('COMMIT');
        return rows[0].org;
      } finally {
        client.release();
      }
    });

    expect(inside).toBe(DEFAULT_ORG_ID);
    expect((await probe.query(SETTING)).rows[0].org || null).toBeNull();
  });

  const PID = 'SELECT pg_backend_pid() AS pid';
  const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
  const pidAndOrg = async () => (await probe.query(`${PID}, current_setting('app.org_id', true) AS org`)).rows[0];

  it('gives the next org a clean connection: org A, then org B, on the same backend', async () => {
    const scoped = orgScopedPool(probe);
    const read = () => scoped.query(`${PID}, current_setting('app.org_id', true) AS org`);

    const a = (await runWithOrg(DEFAULT_ORG_ID, read)).rows[0];
    const between = await pidAndOrg();
    const b = (await runWithOrg(OTHER_ORG, read)).rows[0];

    expect(a.org).toBe(DEFAULT_ORG_ID);
    expect(b.org).toBe(OTHER_ORG);
    expect(between.org || null).toBeNull();
    expect(new Set([a.pid, between.pid, b.pid]).size).toBe(1);
  });

  it('rolls back a failed statement and keeps the connection, clean, for the next borrower', async () => {
    const scoped = orgScopedPool(probe);
    const before = await pidAndOrg();

    const duplicate = runWithOrg(DEFAULT_ORG_ID, () =>
      scoped.query("INSERT INTO users (email, password_hash, name, status) VALUES ($1, 'x', 'Dup', 'active')", [email])
    );

    await expect(duplicate).rejects.toMatchObject({ code: '23505' });
    const after = await pidAndOrg();
    expect(after.pid).toBe(before.pid);
    expect(after.org || null).toBeNull();
  });

  it('rolls back and destroys a client released without COMMIT', async () => {
    const scoped = orgScopedPool(probe);
    const abandoned = `${mark}-abandoned@example.com`;
    const pid = await runWithOrg(DEFAULT_ORG_ID, async () => {
      const client = await scoped.connect();
      await client.query('BEGIN');
      await client.query("INSERT INTO users (email, password_hash, name, status) VALUES ($1, 'x', 'Gone', 'active')", [
        abandoned,
      ]);
      const { rows } = await client.query(PID);
      client.release();
      return rows[0].pid;
    });

    const next = await pidAndOrg();
    expect(next.pid).not.toBe(pid);
    expect(next.org || null).toBeNull();
    expect((await h.query('SELECT 1 FROM users WHERE email = $1', [abandoned])).rows).toEqual([]);
  });
});

describe('system path', () => {
  it('finds a login user and lists the orgs', async () => {
    const adapter = db.getAdapter();

    expect(await findLoginUser(adapter, email)).toMatchObject({ orgId: DEFAULT_ORG_ID });
    expect(await findLoginUser(adapter, `nobody-${mark}@example.com`)).toBeNull();
    expect(await listOrgIds(adapter)).toContain(DEFAULT_ORG_ID);
  });
});

describe('jobs', () => {
  it('runs every sweep inside each org', async () => {
    const adapter = db.getAdapter();
    for (const orgId of await listOrgIds(adapter)) {
      await runWithOrg(orgId, async () => {
        await expireDue();
        await expireLoyaltyPoints();
        await markOverdue();
        await sweepStaleEntries();
      });
    }
  });

  it('claims deliveries through the system path and books each in its org', async () => {
    const adapter = db.getAdapter();
    await expect(
      runDeliveries({
        claimDueDeliveries: (limit) => claimDueDeliveries(adapter, limit),
        markDelivery: (id, m) => adapter.markDelivery(id, m),
        getSettings: () => adapter.getSettings(),
      })
    ).resolves.toBeUndefined();
  });
});
