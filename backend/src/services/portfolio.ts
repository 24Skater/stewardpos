import db from './database';
import { runWithOrg } from './orgContext';
import { listMembershipsForIdentity } from './systemDb';
import { linkedAccount } from './orgSwitch';
import { checkEntitlement } from './platform/entitlements';
import { tenantOrigin } from './platform/domain';
import { getSalesSummary, parseRange } from './reports';
import { storeToday } from './invoices';
import { toCents } from './pricing';
import { hasPermission } from '../api/middleware/authorize';
import type { AuthRole } from '../api/middleware/auth';
import logger from '../utils/logger';

const ORG_CONCURRENCY = 4;
const ORG_TIMEOUT_MS = 3000;

/** The five numbers a person sees about an org they may read reports for; nothing else leaves the org. */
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
  /** The org's own host; null on a standalone install, where this is the only org. */
  url: string | null;
  subscriptionState: string | null;
  figures: PortfolioFigures | null;
}

/** The current org's figures, from the same service and adapter calls its own dashboard and reports use. */
async function readFigures(): Promise<PortfolioFigures> {
  const adapter = db.getAdapter();
  // UTC day, as the dashboard's "today" tile asks for it.
  const today = new Date().toISOString().slice(0, 10);
  const [sales, aging, members] = await Promise.all([
    getSalesSummary(parseRange({ from: today, to: today })),
    storeToday().then((asOf) => adapter.getArAging(asOf)),
    adapter.listSubscriptions({ status: 'active' }),
  ]);
  return {
    salesTodayCents: toCents(sales.net),
    salesTodayCount: sales.orderCount,
    openInvoicesCount: aging.invoiceCount,
    openInvoicesCents: aging.totalCents,
    activeMembers: members.length,
  };
}

/** Entitlement decides the figures: revoked and never-subscribed orgs show their state and nothing else. */
async function cardInOrg(orgId: string, name: string, url: string | null, roles: AuthRole[]): Promise<PortfolioCard> {
  const entitlement = await checkEntitlement(orgId, false);
  const subscriptionState = entitlement.allow
    ? entitlement.state
    : entitlement.reason === 'revoked'
      ? 'REVOKED'
      : 'NOT_SUBSCRIBED';
  const mayRead = entitlement.allow && hasPermission(roles, 'reports', 'read');
  return { orgId, name, url, subscriptionState, figures: mayRead ? await readFigures() : null };
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), ORG_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** One org under its own row-level security; a failed or slow org is left out, never guessed at. */
async function hostedCard(
  m: { orgId: string; userId: string; name: string; slug: string },
  identityId: string
): Promise<PortfolioCard | null> {
  try {
    return await withTimeout(
      runWithOrg(m.orgId, async () => {
        // Authorization is this person's own active, linked, non-till-only row in that org, re-read now.
        const account = await linkedAccount(m.userId, identityId, m.orgId);
        if (!account) return null;
        return cardInOrg(m.orgId, m.name, tenantOrigin(m.slug), (account.roles as AuthRole[]) ?? []);
      })
    );
  } catch (error) {
    logger.warn(`[portfolio] org ${m.orgId} left out: ${error instanceof Error ? error.message : 'failed'}`);
    return null;
  }
}

/** Runs `task` over `items`, at most `limit` at a time, keeping order. */
async function mapLimited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Hosted: every org this identity is an active, linked member of, in name order. */
export async function getHostedPortfolio(identityId: string): Promise<PortfolioCard[]> {
  const memberships = await listMembershipsForIdentity(db.getAdapter(), identityId);
  const cards = (await mapLimited(memberships, ORG_CONCURRENCY, (m) => hostedCard(m, identityId))).filter(
    (card): card is PortfolioCard => card !== null
  );
  logger.info(`[portfolio] identity ${identityId}: ${cards.length} orgs`);
  return cards;
}

/** Standalone: the one org, for the signed-in person's own roles. Run inside that org's context. */
export async function getStandalonePortfolio(orgId: string, roles: AuthRole[]): Promise<PortfolioCard[]> {
  const settings = (await db.getAdapter().getSettings()) as { storeName?: string } | null;
  return [await cardInOrg(orgId, settings?.storeName || 'StewardPOS', null, roles)];
}
