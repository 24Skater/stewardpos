import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AuthLayout, Button, Input, Label } from '@steward-apps/ui';
import { authApi } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';
import { useToast } from '@/hooks/use-toast';
import { ShieldAlert } from 'lucide-react';
import Logo from '@/components/Logo';

/**
 * The page behind the one-time link an invite mails (a first administrator, or a person an admin added): `/accept-invite#token=...`.
 * One password field serves both cases: a new person chooses a password, and a person who already has a sign-in enters it, which links this organization to it and changes nothing.
 * The token rides in the fragment, which browsers never send to a server or in a Referer header.
 */
export default function AcceptInvite() {
  const { hash } = useLocation();
  // Copied once, then the fragment is dropped from the address bar so the token is not left in history or screenshots.
  const [token] = useState(() => new URLSearchParams(hash.replace(/^#/, '')).get('token'));
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const navigate = useNavigate();
  const { toast } = useToast();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setLoading(true);
    setFailure(null);
    try {
      await authApi.acceptInvite({ token, password });
      toast({ title: 'Done', description: 'Sign in with your password.' });
      navigate('/login', { replace: true });
    } catch (error: unknown) {
      setFailure(getErrorMessage(error, 'Could not accept the invitation'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout>
      <div className="flex flex-col items-center mb-8">
        <Logo variant="lockup" className="mb-6" />
        <h1 className="text-2xl font-bold text-foreground font-headline">Join your organization</h1>
        <p className="text-sm text-muted-foreground mt-1">This link works once and expires after 72 hours.</p>
        <p className="text-sm text-muted-foreground mt-1 text-center">
          New here? Choose a password of at least 12 characters. Already have a StewardPOS sign-in? Enter your existing one; it stays as it is.
        </p>
      </div>
      {token ? (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="invite-password">Password</Label>
            <Input
              id="invite-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              required
            />
          </div>
          {failure && (
            <div role="alert" className="flex items-start gap-2 text-sm text-destructive bg-destructive/10 rounded-md px-3 py-2">
              <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span>{failure}</span>
            </div>
          )}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? 'Saving...' : 'Set password'}
          </Button>
        </form>
      ) : (
        <p role="alert" className="text-sm text-center text-destructive">
          This invite link is incomplete. Open the link from your email again, or <Link to="/login" className="underline">sign in</Link>.
        </p>
      )}
    </AuthLayout>
  );
}
