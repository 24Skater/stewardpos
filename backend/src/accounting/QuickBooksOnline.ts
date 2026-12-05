import db from '../services/database';
import { currentOrgId } from '../services/orgContext';
import { encryptCredentials, decryptCredentials } from '../services/credentialCrypto';
import { AppError } from '../utils/errors';
import type { DailySummary } from '../services/journal';
import type { AccountingConnection, AccountingEnvironment } from '../adapters/db/accounting';
import type { AccountingPort } from './AccountingPort';

/**
 * QuickBooks Online (T-40). Every shop connects its own Intuit app to its own company, so the client id
 * and secret, the realm and the tokens are per org, held encrypted in `accounting_connections`. Nothing
 * here logs a token, a secret or an Intuit response body.
 */
export const QBO = 'qbo';
export const AUTHORIZE_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const API_HOST: Record<AccountingEnvironment, string> = {
  sandbox: 'https://sandbox-quickbooks.api.intuit.com',
  production: 'https://quickbooks.api.intuit.com',
};
const MINOR_VERSION = 70;
const REQUEST_TIMEOUT_MS = 15_000;
const REALM = /^\d{4,20}$/;
const MAX_ERROR_TEXT = 300;

export type Http = (url: string, init: RequestInit) => Promise<Response>;
const defaultHttp: Http = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

/** The plain-language reason a call failed; `reconnect` means the saved connection is no longer usable. */
export class QboError extends AppError {
  constructor(message: string, public readonly reconnect = false) {
    super(message, 502);
  }
}

export interface QboSecrets {
  clientId: string;
  clientSecret: string;
  accessToken?: string;
  refreshToken?: string;
  /** Epoch ms the access token stops working. */
  accessExpiresAt?: number;
}

export interface QboAccount {
  id: string;
  name: string;
  type: string;
  subType: string;
}

const EMPTY: Omit<AccountingConnection, 'credentials'> = {
  provider: QBO, realmId: null, environment: 'production', connectNonce: null, connectExpiresAt: null, connectedAt: null,
};

/** The org's saved connection and its decrypted secrets, or nulls. */
export async function loadConnection(): Promise<{ conn: AccountingConnection; secrets: QboSecrets | null }> {
  const conn = (await db.getAdapter().getAccountingConnection(QBO)) ?? { ...EMPTY, credentials: null };
  const secrets = conn.credentials ? (decryptCredentials(JSON.parse(conn.credentials)) as unknown as QboSecrets) : null;
  return { conn, secrets };
}

export async function saveConnection(conn: AccountingConnection, secrets: QboSecrets | null): Promise<void> {
  const credentials = secrets ? JSON.stringify(encryptCredentials({ ...secrets })) : null;
  await db.getAdapter().saveAccountingConnection({ ...conn, credentials });
}

/** What Intuit said in a Fault, trimmed; never the whole body. */
function faultText(body: unknown): string {
  const fault = (body as { Fault?: { Error?: Array<{ Message?: string; Detail?: string }> } } | null)?.Fault?.Error?.[0];
  return [fault?.Message, fault?.Detail].filter(Boolean).join(': ').slice(0, MAX_ERROR_TEXT);
}

const json = async (res: Response): Promise<unknown> => {
  try {
    return await res.json();
  } catch {
    return null;
  }
};

export class QuickBooksOnline implements AccountingPort {
  readonly enabled = true;

  constructor(private readonly http: Http = defaultHttp) {}

  /** Trades the one-time code for tokens and stores them with the realm. Throws a QboError saying what to fix. */
  async exchangeCode(code: string, realmId: string, redirectUri: string): Promise<void> {
    const { conn, secrets } = await loadConnection();
    if (!secrets) throw new QboError('Enter the client id and secret from your Intuit app first.');
    if (!REALM.test(realmId)) throw new QboError('Intuit did not say which QuickBooks company was connected. Try Connect again.');
    const tokens = await this.tokenCall(secrets, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, redirectUri);
    await saveConnection({ ...conn, realmId, connectedAt: Date.now() }, { ...secrets, ...tokens });
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const info = (await this.api('GET', '/companyinfo/{realm}')) as { CompanyInfo?: { CompanyName?: string } };
      return { ok: true, message: `Connected to ${info.CompanyInfo?.CompanyName ?? 'your QuickBooks company'}.` };
    } catch (error) {
      if (error instanceof QboError) return { ok: false, message: error.message };
      throw error;
    }
  }

  /** The active accounts, for the mapping screen. */
  async chartOfAccounts(): Promise<QboAccount[]> {
    const query = encodeURIComponent('select Id, Name, AccountType, AccountSubType from Account where Active = true maxresults 1000');
    const body = (await this.api('GET', `/query?query=${query}`)) as {
      QueryResponse?: { Account?: Array<{ Id: string; Name: string; AccountType: string; AccountSubType?: string }> };
    };
    return (body.QueryResponse?.Account ?? []).map((a) => ({ id: a.Id, name: a.Name, type: a.AccountType, subType: a.AccountSubType ?? '' }));
  }

  /**
   * One JournalEntry for the day. Safe to call twice: the DocNumber is looked up first (covers a response
   * lost after Intuit saved it) and the request id makes Intuit itself treat a repeat as the same request.
   */
  async postDailySummary(summary: DailySummary): Promise<{ externalRef: string | null }> {
    const unmapped = summary.lines.filter((l) => !l.accountRef);
    if (unmapped.length > 0) {
      throw new QboError(`${unmapped.length} source(s) have no QuickBooks account yet (for example ${unmapped[0].label}). Map them, and this day posts on the next run.`);
    }
    const docNumber = `SP-${summary.date}`;
    const existing = (await this.api('GET', `/query?query=${encodeURIComponent(`select Id from JournalEntry where DocNumber = '${docNumber}'`)}`)) as {
      QueryResponse?: { JournalEntry?: Array<{ Id: string }> };
    };
    const found = existing.QueryResponse?.JournalEntry?.[0];
    if (found) return { externalRef: found.Id };

    const entry = {
      DocNumber: docNumber,
      TxnDate: summary.date,
      PrivateNote: `StewardPOS daily summary for ${summary.date}`,
      Line: summary.lines.map((l) => ({
        DetailType: 'JournalEntryLineDetail',
        Amount: Number((l.cents / 100).toFixed(2)),
        Description: l.label,
        JournalEntryLineDetail: { PostingType: l.side === 'debit' ? 'Debit' : 'Credit', AccountRef: { value: l.accountRef } },
      })),
    };
    // Intuit caps request ids at 50 characters, so the org's dashes and the date's are dropped (3+32+1+8).
    const requestId = `sp-${currentOrgId().replace(/-/g, '')}-${summary.date.replace(/-/g, '')}`;
    const created = (await this.api('POST', `/journalentry?requestid=${requestId}`, entry)) as { JournalEntry?: { Id?: string } };
    return { externalRef: created.JournalEntry?.Id ?? null };
  }

  /** A company API call; on a 401 the tokens are refreshed once and the call repeated. */
  private async api(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const { conn, secrets } = await loadConnection();
    if (!secrets?.refreshToken || !conn.realmId) throw new QboError('QuickBooks is not connected. Use Connect to link your company.', true);

    let current = secrets;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!current.accessToken || (current.accessExpiresAt ?? 0) <= Date.now() + 30_000) current = await this.refresh(conn, current);
      const sep = path.includes('?') ? '&' : '?';
      const url = `${API_HOST[conn.environment]}/v3/company/${conn.realmId}${path.replace('/{realm}', `/${conn.realmId}`)}${sep}minorversion=${MINOR_VERSION}`;
      const res = await this.http(url, {
        method,
        headers: { Authorization: `Bearer ${current.accessToken}`, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 401 && attempt === 0) {
        current = await this.refresh(conn, { ...current, accessToken: undefined });
        continue;
      }
      return this.parse(res);
    }
    throw new QboError('QuickBooks no longer accepts the saved connection. Use Connect again.', true);
  }

  private async parse(res: Response): Promise<unknown> {
    const body = await json(res);
    if (res.ok) return body;
    if (res.status === 401) throw new QboError('QuickBooks no longer accepts the saved connection. Use Connect again.', true);
    if (res.status === 403) throw new QboError('QuickBooks refused the request. The app may have lost access to the company; use Connect again.', true);
    const detail = faultText(body);
    throw new QboError(`QuickBooks rejected the request (HTTP ${res.status})${detail ? `: ${detail}` : ''}.`);
  }

  private async refresh(conn: AccountingConnection, secrets: QboSecrets): Promise<QboSecrets> {
    const tokens = await this.tokenCall(secrets, { grant_type: 'refresh_token', refresh_token: secrets.refreshToken ?? '' }, null);
    const next = { ...secrets, ...tokens };
    await saveConnection(conn, next);
    return next;
  }

  private async tokenCall(secrets: QboSecrets, form: Record<string, string>, redirectUri: string | null): Promise<Partial<QboSecrets>> {
    const basic = Buffer.from(`${secrets.clientId}:${secrets.clientSecret}`).toString('base64');
    const res = await this.http(TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
    const body = (await json(res)) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string } | null;
    if (!res.ok || !body?.access_token || !body.refresh_token) throw this.tokenError(res.status, body?.error, redirectUri);
    return { accessToken: body.access_token, refreshToken: body.refresh_token, accessExpiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  }

  private tokenError(status: number, code: string | undefined, redirectUri: string | null): QboError {
    if (code === 'invalid_client' || status === 401) {
      return new QboError('Intuit did not accept the client id or secret. Copy them again from the Keys tab of your Intuit app, and check the Sandbox or Production choice matches the keys.');
    }
    if (redirectUri) {
      return new QboError(`Intuit rejected the sign-in. The redirect URI in your Intuit app does not match ${redirectUri}, or the sign-in expired. Fix the URI and use Connect again.`);
    }
    return new QboError('QuickBooks no longer accepts the saved connection (it may have been revoked or unused for 100 days). Use Connect again.', true);
  }
}
