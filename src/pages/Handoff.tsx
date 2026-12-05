import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AuthLayout } from '@steward-apps/ui';
import { authApi } from '@/lib/api';
import { authStore } from '@/lib/auth-store';
import { useInvalidateSession } from '@/hooks/queries/useSession';
import { getErrorMessage } from '@/lib/errors';
import { ShieldAlert } from 'lucide-react';
import Logo from '@/components/Logo';

/**
 * The landing page of an organization switch: `/handoff#token=...`. It trades the one-time code in the fragment
 * for a session on this host, once, and drops the fragment from the address bar so the code is not left in
 * history. The code is single use, so the exchange is guarded against a second run.
 */
export default function Handoff() {
  const { hash } = useLocation();
  const [token] = useState(() => new URLSearchParams(hash.replace(/^#/, '')).get('token'));
  const [failure, setFailure] = useState<string | null>(token ? null : 'This link is incomplete.');
  const hasRun = useRef(false);
  const navigate = useNavigate();
  const invalidateSession = useInvalidateSession();

  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
    if (!token || hasRun.current) return;
    hasRun.current = true;
    (async () => {
      try {
        const session = await authApi.handoff(token);
        // Any session left from an earlier visit to this host (or an assumed till) is replaced, not mixed in.
        authStore.clearToken();
        authStore.setToken(session.token, session.expiresIn);
        await invalidateSession();
        navigate('/admin', { replace: true });
      } catch (error: unknown) {
        setFailure(getErrorMessage(error, 'Could not switch organizations'));
      }
    })();
  }, [token, navigate, invalidateSession]);

  return (
    <AuthLayout>
      <div className="flex flex-col items-center mb-8">
        <Logo variant="lockup" className="mb-6" />
        <h1 className="text-2xl font-bold text-foreground font-headline">Switching organization</h1>
      </div>
      {failure ? (
        <p role="alert" className="flex items-start justify-center gap-2 text-sm text-center text-destructive">
          <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {failure} Go back and switch again, or <Link to="/login" className="underline">sign in</Link>.
          </span>
        </p>
      ) : (
        <p role="status" className="text-sm text-center text-muted-foreground">
          Signing you in...
        </p>
      )}
    </AuthLayout>
  );
}
