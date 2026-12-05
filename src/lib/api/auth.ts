import { apiClient } from '../api-client';
import type { Shift } from './registers';
import type { LoginRequest, LoginResponse, SessionResponse } from './types';

/**
 * What a till session returns.
 *
 * `user` and `shift` are null on a register with sign-in off: there is no
 * cashier to name and no shift to open, and the session is the register itself.
 */
export interface TillSession {
  token: string;
  expiresIn: string;
  register: { id: string; name?: string; displayCode?: string };
  user: { id: string; name: string; email: string } | null;
  shift: Shift | null;
}

/** What `POST /api/auth/till/assume` returns to a back-office browser. */
export interface AssumedTillSession extends Omit<TillSession, 'user'> {
  /** The cashier being covered. Recorded on the shift, never attributed to. */
  actingAs: { id: string; name: string } | null;
}

export interface OrgChoice {
  orgId: string;
  name: string;
  slug: string;
  current: boolean;
}

export interface PortfolioFigures {
  salesTodayCents: number;
  salesTodayCount: number;
  openInvoicesCount: number;
  openInvoicesCents: number;
  activeMembers: number;
}

export interface PortfolioCard {
  orgId: string;
  name: string;
  url: string | null;
  subscriptionState: string | null;
  /** Null when the person's role in that org does not allow reports, or the org is not subscribed. */
  figures: PortfolioFigures | null;
}

/** Auth endpoints (`backend/src/api/routes/auth.ts`, `backend/src/api/routes/till.ts`). */
export const authApi = {
  login: (body: LoginRequest) => apiClient.post<LoginResponse>('/api/auth/login', body),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    apiClient.post<{ token: string; expiresIn: string }>('/api/auth/password', body),
  /** Sets the first administrator's password from the one-time link provisioning mailed. No session. */
  acceptInvite: (body: { token: string; password: string }) => apiClient.post<void>('/api/auth/invite/accept', body),
  /** The orgs this person works in (hosted only: 404 elsewhere). The current one is marked. */
  orgs: () => apiClient.get<OrgChoice[]>('/api/auth/orgs'),
  /** One card per org the person works in, with headline figures where their role there allows (T-63). */
  portfolio: () => apiClient.get<PortfolioCard[]>('/api/portfolio'),
  /** The URL, on the other org's host, that carries a one-time hand-off code. */
  switchOrg: (orgId: string) => apiClient.post<{ url: string }>('/api/auth/switch', { orgId }),
  /** Trades a hand-off code (from the URL fragment) for a session in this host's org. No session needed. */
  handoff: (token: string) => apiClient.post<{ token: string; expiresIn: string }>('/api/auth/handoff', { token }),
  logout: () => apiClient.post<void>('/api/auth/logout'),
  session: () => apiClient.get<SessionResponse>('/api/auth/session'),
  /** Set only while the console is unreachable and the paid period is over (T-58). */
  entitlementNotice: () => apiClient.get<{ graceUntil: string | null }>('/api/auth/entitlement-notice'),
  refresh: () => apiClient.post<{ token: string; expiresIn?: string }>('/api/auth/refresh'),

  /**
   * Exchange this terminal's device token for a session.
   *
   * The register is whichever one `X-Register-Token` proves this terminal to be
   * — `api-client.ts` attaches it — so nothing here names one. Omit `pin` on a
   * register with sign-in off: the endpoint refuses a PIN it did not ask for
   * rather than ignoring it, which is why an absent PIN must not reach the wire
   * as a key at all.
   */
  till: (body: { pin?: string }) =>
    apiClient.post<TillSession>('/api/auth/till', body.pin ? { pin: body.pin } : {}),

  /** Open a register from a back-office browser. Requires `registers:write`. */
  assumeTill: (body: { registerId: string; emulateUserId?: string }) =>
    apiClient.post<AssumedTillSession>('/api/auth/till/assume', body),
};
