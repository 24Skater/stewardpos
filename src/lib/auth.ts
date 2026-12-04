import { apiClient } from './api-client';
import { authStore } from './auth-store';
import type { SessionResponse } from './api/types';
import { PERMISSION_RESOURCES, type RolePermissions } from './permissions';
import { logger } from './logger';
import { clearOnLogout } from './offline/identity';

export interface AuthSession {
  user: {
    id: string;
    email: string;
    name: string;
    roleIds: string[];
    roles: Array<{
      id: string;
      name: string;
      systemRole?: string;
      permissions: RolePermissions;
    }>;
  };
  permissions: RolePermissions;
}

let currentSession: AuthSession | null = null;

/**
 * Drop the in-module session cache.
 *
 * There was no way to do this, and it mattered. `useInvalidateSession()` clears
 * the TanStack cache and lets the query re-run — but the query calls
 * `getCurrentSession()`, which returned this variable from its early-return
 * branch without asking the server. So the "refreshed" session was the same
 * object as before, and a permission or role change mid-session kept gating the
 * UI on whatever was loaded at sign-in until a full page reload.
 *
 * Login was unaffected because that path writes a fresh session directly, which
 * is why this survived: the case it breaks is the one nobody tests by hand.
 */
export function clearSessionCache(): void {
  currentSession = null;
}

export async function getCurrentSession(): Promise<AuthSession | null> {
  // Check if token exists and is not expired
  if (!authStore.getToken() || authStore.isTokenExpired()) {
    currentSession = null;
    return null;
  }

  // If we have a cached session, return it
  if (currentSession) {
    return currentSession;
  }

  try {
    const response = await apiClient.get<SessionResponse>('/api/auth/session');
    if (response?.user) {
      const user = response.user;
      
      // Ensure user has required properties
      if (!user.id || !user.email || !user.name) {
        logger.warn('Session response missing required user fields');
        authStore.clearToken();
        currentSession = null;
        return null;
      }

      // Merge permissions from roles
      const permissions = mergePermissions(
        (user.roles || []).map((r) => r.permissions || ({} as RolePermissions))
      );

      currentSession = {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          roleIds: user.roleIds || [],
          roles: user.roles || [],
        },
        permissions,
      };
      return currentSession;
    }
  } catch (error) {
    currentSession = null;
    // fetch rejects with TypeError when there is no connection: the token may still be good,
    // so keep it and let an offline till carry on (T-41). Anything else means it was refused.
    if (!(error instanceof TypeError)) authStore.clearToken();
  }

  return null;
}

export function logout(): void {
  authStore.clearToken();
  currentSession = null;
  void clearOnLogout();
  // Optionally call backend logout endpoint
  apiClient.post('/api/auth/logout').catch(() => {
    // Ignore errors on logout
  });
}

/**
 * Whether the session may take `action` on `domain`.
 *
 * Admins pass regardless, matching the server's `requirePermission`: a resource
 * key added later must not lock out the account that has to configure it. Keep
 * the two in step - this decides what the UI offers, the server decides what it
 * accepts, and a mismatch shows up as a control that always 403s.
 */
export function hasPermission(
  session: AuthSession | null,
  domain: keyof RolePermissions,
  action: 'read' | 'write' | 'delete'
): boolean {
  if (!session) return false;
  if (isAdmin(session)) return true;
  return session.permissions[domain]?.[action] === true;
}

export function isAdmin(session: AuthSession | null): boolean {
  return (session?.user?.roles || []).some((role) => role.systemRole === 'admin');
}

export function hasAnyRole(session: AuthSession | null, roleNames: string[]): boolean {
  if (!session || !session.user?.roles) return false;
  return session.user.roles.some(role => roleNames.includes(role.systemRole || role.name));
}

export function hasRole(session: AuthSession | null, roleName: string): boolean {
  return hasAnyRole(session, [roleName]);
}

function mergePermissions(permissionsArray: RolePermissions[]): RolePermissions {
  // Built from PERMISSION_RESOURCES so a new resource cannot be added to the
  // model and silently forgotten here, which would leave it permanently denied.
  const merged = Object.fromEntries(
    PERMISSION_RESOURCES.map((resource) => [
      resource,
      { read: false, write: false, delete: false },
    ])
  ) as unknown as RolePermissions;

  for (const perms of permissionsArray) {
    for (const domain in merged) {
      const key = domain as keyof RolePermissions;
      // A role's permissions JSONB need not carry every key - one written before
      // a resource existed, or edited by hand, simply omits it. Reading through
      // an absent key would throw and take down every page behind the session.
      const granted = perms?.[key];
      merged[key].read = merged[key].read || granted?.read === true;
      merged[key].write = merged[key].write || granted?.write === true;
      merged[key].delete = merged[key].delete || granted?.delete === true;
    }
  }

  return merged;
}
