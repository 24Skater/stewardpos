import type { QboAccount } from './QuickBooksOnline';

/**
 * Suggests a QuickBooks account for each journal source kind from the company's chart of accounts, by
 * account type and name. Only kinds with no mapping yet are filled, so a shop's choices are never overwritten.
 */
const has = (name: string, ...words: string[]): boolean => words.some((w) => name.toLowerCase().includes(w));

type Rule = (a: QboAccount) => boolean;
const RULES: Record<string, Rule[]> = {
  revenue: [(a) => a.type === 'Income' && has(a.name, 'sales'), (a) => a.type === 'Income'],
  tax: [(a) => a.type === 'Other Current Liability' && has(a.name, 'sales tax')],
  tender: [(a) => has(a.name, 'undeposited'), (a) => a.type === 'Bank'],
  tip: [(a) => has(a.name, 'tip')],
  gift_card_sold: [(a) => has(a.name, 'gift')],
  donation: [(a) => has(a.name, 'donation')],
  discount: [(a) => has(a.name, 'discount')],
  invoice_payment: [(a) => a.type === 'Accounts Receivable'],
  refund: [(a) => has(a.name, 'return', 'refund')],
};

/** Source kind to account id for every kind in `missing` that the chart can answer. */
export function suggestMappings(accounts: readonly QboAccount[], missing: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kind of missing) {
    for (const rule of RULES[kind] ?? []) {
      const match = accounts.find(rule);
      if (match) {
        out[kind] = match.id;
        break;
      }
    }
  }
  return out;
}
