import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import AdminLayout from '@/components/AdminLayout';
import { authApi } from '@/lib/api';
import type { PortfolioCard } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

const formatCents = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

/**
 * Every organization this person works in, with five headline figures where their role there allows reports.
 * Read-only: "Open" is the same hand-off the header switcher uses, so each org is managed on its own host.
 */
export default function Portfolio() {
  const [cards, setCards] = useState<PortfolioCard[] | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let isLive = true;
    authApi.portfolio().then(
      (list) => isLive && setCards(Array.isArray(list) ? list : []),
      (error: unknown) => isLive && setFailure(getErrorMessage(error, 'Could not load your organizations'))
    );
    // Best effort: standalone answers 404, and then no card needs an Open button anyway.
    authApi.orgs().then(
      (list) => isLive && setCurrentId(list.find((org) => org.current)?.orgId ?? null),
      () => undefined
    );
    return () => {
      isLive = false;
    };
  }, []);

  const handleOpen = async (orgId: string) => {
    setFailure(null);
    try {
      const { url } = await authApi.switchOrg(orgId);
      window.location.assign(url);
    } catch (error: unknown) {
      setFailure(getErrorMessage(error, 'Could not open that organization'));
    }
  };

  return (
    <AdminLayout>
      <div className="p-6 space-y-6">
        <h1 className="text-2xl font-bold">My Organizations</h1>
        {failure && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        {cards === null && !failure && <p className="text-muted-foreground">Loading...</p>}
        {cards?.length === 0 && <p className="text-muted-foreground">No organizations to show.</p>}
        <div className="grid gap-4 md:grid-cols-2">
          {cards?.map((card) => (
            <Card key={card.orgId} aria-label={card.name}>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle>{card.name}</CardTitle>
                {card.subscriptionState && <Badge variant="outline">{card.subscriptionState}</Badge>}
              </CardHeader>
              <CardContent className="space-y-3">
                {card.figures ? (
                  <dl className="grid grid-cols-2 gap-2 text-sm">
                    <dt className="text-muted-foreground">Sales today</dt>
                    <dd>
                      {formatCents(card.figures.salesTodayCents)} ({card.figures.salesTodayCount})
                    </dd>
                    <dt className="text-muted-foreground">Open invoices</dt>
                    <dd>
                      {card.figures.openInvoicesCount} ({formatCents(card.figures.openInvoicesCents)})
                    </dd>
                    <dt className="text-muted-foreground">Active members</dt>
                    <dd>{card.figures.activeMembers}</dd>
                  </dl>
                ) : (
                  <p className="text-sm text-muted-foreground">Figures are not available for this organization.</p>
                )}
                {card.orgId === currentId ? (
                  <Button asChild variant="outline" size="sm">
                    <Link to="/admin">Current organization</Link>
                  </Button>
                ) : (
                  card.url && (
                    <Button variant="outline" size="sm" onClick={() => void handleOpen(card.orgId)}>
                      Open {card.name}
                    </Button>
                  )
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </AdminLayout>
  );
}
