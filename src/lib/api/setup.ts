import { apiClient } from '../api-client';

export type DatabaseAdapterName = 'postgres' | 'sqlite';
export type AuthMethod = 'local' | 'google' | 'oidc';

/**
 * Which database setup should provision. Connection details are deliberately absent: the server only
 * ever provisions the database its own DB_* environment variables point at, and rejects a body that
 * carries a host, credentials or file.
 */
export interface DatabaseConfigInput {
  adapter: DatabaseAdapterName;
}

export interface SetupStatus {
  isInitialized: boolean;
  hasAdminUser: boolean;
  needsSetup: boolean;
  databaseAdapter: DatabaseAdapterName;
}

export interface CompleteSetupRequest {
  adminUser: {
    name: string;
    email: string;
    password: string;
  };
  database: DatabaseConfigInput;
  auth: {
    methods: AuthMethod[];
    google?: { clientId?: string; clientSecret?: string };
    oidc?: { issuer?: string; clientId?: string; clientSecret?: string };
  };
  environment?: 'development' | 'staging' | 'production';
  demoMode?: boolean;
  replication?: {
    enabled?: boolean;
    source?: 'dev' | 'qa' | 'prod';
    target?: 'dev' | 'qa' | 'prod';
  };
}

/**
 * First-run setup (`backend/src/api/routes/setup.ts`).
 *
 * Unauthenticated by design, and guarded server-side: once an admin exists,
 * `complete` is rejected outright, so these cannot be
 * replayed to take over a live install.
 */
export const setupApi = {
  status: () => apiClient.get<SetupStatus>('/api/setup/status'),
  complete: (body: CompleteSetupRequest) => apiClient.post<unknown>('/api/setup/complete', body),
};
