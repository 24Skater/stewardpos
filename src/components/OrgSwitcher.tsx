import { useEffect, useState } from 'react';
import { authApi } from '@/lib/api';
import type { OrgChoice } from '@/lib/api/auth';
import { getErrorMessage } from '@/lib/errors';

/**
 * Moves a person who works in several organizations to another one. Shown only with two or more: a standalone
 * install, a single-org person and a failed lookup all render nothing. Switching asks the server for a one-time
 * hand-off URL on the other org's host and goes there; this session is left as it is.
 */
export default function OrgSwitcher() {
  const [orgs, setOrgs] = useState<OrgChoice[]>([]);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let isLive = true;
    // Best effort: no switcher is the right answer to any failure (standalone answers 404).
    authApi.orgs().then(
      (list) => isLive && setOrgs(Array.isArray(list) ? list : []),
      () => undefined
    );
    return () => {
      isLive = false;
    };
  }, []);

  if (orgs.length < 2) return null;
  const current = orgs.find((org) => org.current);

  const handleChange = async (orgId: string) => {
    setFailure(null);
    try {
      const { url } = await authApi.switchOrg(orgId);
      window.location.assign(url);
    } catch (error: unknown) {
      setFailure(getErrorMessage(error, 'Could not switch organizations'));
    }
  };

  return (
    <div className="mt-2">
      <label htmlFor="org-switcher" className="sr-only">
        Organization
      </label>
      <select
        id="org-switcher"
        value={current?.orgId ?? ''}
        onChange={(e) => void handleChange(e.target.value)}
        className="w-full rounded-md border border-sidebar-foreground/20 bg-transparent px-2 py-1 text-xs text-sidebar-foreground"
      >
        {orgs.map((org) => (
          <option key={org.orgId} value={org.orgId}>
            {org.name}
          </option>
        ))}
      </select>
      {failure && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {failure}
        </p>
      )}
    </div>
  );
}
