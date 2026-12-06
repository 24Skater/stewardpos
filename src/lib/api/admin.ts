import { apiClient } from '../api-client';
import { qs } from './qs';
import type {
  AuditLog,
  Role,
  RolePermissions,
  Settings,
  UpdateSettingsRequest,
  User,
} from './types';

export interface CreateUserRequest {
  name: string;
  email: string;
  /** Omitted on hosted installs, which invite instead. */
  password?: string;
  roleIds: string[];
  status?: 'active' | 'inactive';
}

/** `canOverride` is update-only: the create endpoint does not take it. */
export type UpdateUserRequest = Partial<CreateUserRequest> & { canOverride?: boolean };

/** Body of `PUT /api/admin/users/:id/pin`. */
export interface SetPinRequest {
  pin: string;
}

/**
 * What `PUT`/`DELETE /api/admin/users/:id/pin` return.
 *
 * Deliberately narrow: those routes answer only whether a PIN is now set, and
 * the PIN itself is never echoed back. An earlier version of this type claimed
 * `email`, `name`, `status` and `pinSetAt`, none of which those routes send —
 * nothing caught it because no caller read them.
 */
export interface UserPinState {
  id: string;
  pinSet: boolean;
}

/**
 * What `POST /api/admin/users/:id/pin/unlock` returns.
 *
 * A different shape from {@link UserPinState} because it answers a different
 * question — the lockout counters, not whether a PIN exists. `pinLockedUntil`
 * and `pinFailedCount` are always cleared values on a successful unlock; they
 * are returned so a caller can render the new state without a refetch.
 */
export interface UserPinLockState {
  id: string;
  /** Epoch ms, or null if the employee has no PIN. */
  pinSetAt: number | null;
  /** Epoch ms, or null once unlocked. */
  pinLockedUntil: number | null;
  pinFailedCount: number;
}

/**
 * What `POST /api/admin/users/:id/password/unlock` returns.
 *
 * The password counterpart to {@link UserPinLockState}, and deliberately its
 * own shape rather than a shared one: a PIN lockout and a password lockout are
 * separate pieces of state on the same row, and one being cleared says nothing
 * about the other.
 */
export interface UserPasswordLockState {
  id: string;
  /** Epoch ms, or null once unlocked. */
  passwordLockedUntil: number | null;
  passwordFailedCount: number;
}

export interface RoleInput {
  name: string;
  /** Marks the role as one of the built-in archetypes; omit for custom roles. */
  systemRole?: 'admin' | 'supervisor' | 'reporter' | 'standard';
  permissions: RolePermissions;
}

export interface MailStatus {
  hosted: boolean;
  addons: { email: boolean; sms: boolean };
}

export interface EmailTestResult {
  status: 'sent' | 'failed' | 'logged';
  detail: string;
  messageId?: string;
}

export interface SmsTestResult {
  status: 'sent' | 'failed' | 'suppressed';
  detail: string;
  messageId?: string;
}

export interface MessageLogEntry {
  id: string;
  channel: 'email' | 'sms';
  template: string;
  recipient: string;
  status: 'sent' | 'failed' | 'logged' | 'suppressed';
  providerMessageId: string | null;
  error: string | null;
  /** Epoch milliseconds. */
  createdAt: number;
}

export type TemplateChannel = 'email' | 'sms';

export interface MessageTemplate {
  key: string;
  channel: TemplateChannel;
  subject: string;
  body: string;
  enabled: boolean;
  isDefault: boolean;
  vars: string[];
}

export interface TemplatePreview {
  subject: string;
  text: string;
  html?: string;
}

export interface AuditQuery {
  limit?: number;
  offset?: number;
  userId?: string;
  entity?: string;
  action?: string;
  /** Epoch milliseconds; both ends inclusive, as the reporting endpoints read them. */
  from?: number | string;
  to?: number | string;
}

/**
 * Admin endpoints (`backend/src/api/routes/admin.ts`).
 *
 * Everything here sits behind an authenticated admin session; a 401 unwinds to
 * the login redirect inside `api-client`.
 */
export const adminApi = {
  users: {
    list: () => apiClient.get<User[]>('/api/admin/users'),
    create: (body: CreateUserRequest) => apiClient.post<User & { inviteSent?: boolean }>('/api/admin/users', body),
    update: (id: string, body: UpdateUserRequest) =>
      apiClient.put<User>(`/api/admin/users/${id}`, body),
    remove: (id: string) => apiClient.delete<void>(`/api/admin/users/${id}`),
    /** Hosted: mail a pending person a fresh invitation. `inviteSent` is false when the mail did not go out. */
    resendInvite: (id: string) => apiClient.post<{ inviteSent: boolean }>(`/api/admin/users/${id}/invite`, {}),
    /** Set (or replace) an employee's register PIN (`backend/src/api/routes/admin.ts:162`). */
    setPin: (id: string, body: SetPinRequest) =>
      apiClient.put<UserPinState>(`/api/admin/users/${id}/pin`, body),
    /** Clear an employee's PIN, revoking their register sign-on access. Leaves any open shift running. */
    clearPin: (id: string) => apiClient.delete<UserPinState>(`/api/admin/users/${id}/pin`),
    /**
     * Clear a PIN lockout without waiting out the fifteen minutes.
     *
     * Does not change the PIN — the cashier's existing one works again the
     * moment this returns.
     */
    unlockPin: (id: string) =>
      apiClient.post<UserPinLockState>(`/api/admin/users/${id}/pin/unlock`, {}),
    /**
     * Clear a password lockout (`services/passwordLockout.ts`).
     *
     * Separate from `unlockPin` because the two lockouts are separate state:
     * a cashier can be locked out of the till while their password is fine,
     * and an admin locked out of the back office still has a working PIN.
     */
    unlockPassword: (id: string) =>
      apiClient.post<UserPasswordLockState>(`/api/admin/users/${id}/password/unlock`, {}),
  },

  roles: {
    list: () => apiClient.get<Role[]>('/api/admin/roles'),
    create: (body: RoleInput) => apiClient.post<Role>('/api/admin/roles', body),
    update: (id: string, body: Partial<RoleInput>) =>
      apiClient.put<Role>(`/api/admin/roles/${id}`, body),
    remove: (id: string) => apiClient.delete<void>(`/api/admin/roles/${id}`),
  },

  settings: {
    get: () => apiClient.get<Settings>('/api/admin/settings'),
    update: (body: UpdateSettingsRequest) => apiClient.put<Settings>('/api/admin/settings', body),
  },

  mail: {
    /** Hosted or not, and which paid add-ons the console says this org has. */
    status: () => apiClient.get<MailStatus>('/api/admin/mail-status'),
  },

  email: {
    /** Sends through the saved provider; resolves with the real outcome, including `failed`. */
    test: (to: string) =>
      apiClient.post<EmailTestResult>('/api/admin/email/test', { to }),
  },

  templates: {
    list: () => apiClient.get<MessageTemplate[]>('/api/admin/templates'),
    save: (key: string, channel: TemplateChannel, body: { subject: string; body: string; enabled: boolean }) =>
      apiClient.put<unknown>(`/api/admin/templates/${key}/${channel}`, body),
    preview: (key: string, channel: TemplateChannel, body: { subject: string; body: string; enabled: boolean }) =>
      apiClient.post<TemplatePreview>(`/api/admin/templates/${key}/${channel}/preview`, body),
  },

  sms: {
    /** The number must not have opted out; `suppressed` is a normal outcome, not an error. */
    test: (to: string) => apiClient.post<SmsTestResult>('/api/admin/sms/test', { to }),
  },

  /** The delivery log, newest first. */
  messages: (query?: { limit?: number; offset?: number }) =>
    apiClient.get<MessageLogEntry[]>(`/api/admin/messages${qs(query)}`),

  /**
   * Audit log, filtered and paged by the server.
   *
   * Returns the envelope's `meta` alongside the page: the total is what lets a
   * caller page at all, and its absence is why this screen used to pull the
   * newest hundred entries and filter them in the browser.
   */
  audit: (query?: AuditQuery) => apiClient.getList<AuditLog[]>(`/api/admin/audit${qs(query)}`),

  /**
   * Wipe and reseed. **Development only** — the server refuses in production.
   *
   * This is not "reload sample products": it truncates orders and order items,
   * deletes every staff account, and reseeds the demo admin. The confirmation
   * string is required by the server so a misclick cannot trigger it.
   */
  resetDatabase: () => apiClient.post<void>('/api/admin/reset-database', { confirm: 'RESET' }),
};
