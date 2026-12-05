import type { DisplaySnapshot } from './api/display';
import type { TipRequest } from './tips';

/**
 * The customer display's own connection to the server.
 *
 * Deliberately not `apiClient`: that attaches the register's headers and, on a 401, wipes the register
 * token and routes to `/pair`. A display holds a different credential (`X-Display-Token`), which can
 * read one register's current sale and offer a tip choice, nothing else. Read with fetch rather than
 * EventSource so the token travels in a header, never in a URL.
 */

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '';
const TOKEN_KEY = 'steward-display-token';
export const DISPLAY_CHANNEL = 'steward-customer-display';
/** How long the thank-you stays up; the server uses the same figure. */
export const THANK_YOU_MS = 8000;

/** The server refused the token: revoked, never valid, or the feature was switched off. */
export class DisplayAuthError extends Error {
  constructor(public status: number) {
    super(`Display credential refused (${status})`);
    this.name = 'DisplayAuthError';
  }
}

/** localStorage can throw (private browsing); the token then lives for this page load only. */
let memoryToken: string | null = null;

export function getDisplayToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

export function setDisplayToken(token: string): void {
  memoryToken = token;
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Kept in memory above.
  }
}

export function clearDisplayToken(): void {
  memoryToken = null;
  try {
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing stored.
  }
}

async function failureMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  return body.error || body.message || 'Something went wrong';
}

/** Redeem a pairing code from the admin screen for a display token. */
export async function pairDisplay(code: string): Promise<string> {
  const response = await fetch(`${API_BASE_URL}/api/display/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (!response.ok) throw new Error(await failureMessage(response));
  const body = (await response.json()) as { data: { token: string } };
  return body.data.token;
}

/** Offer the customer's tip choice. The server validates and prices it; refusals throw with its message. */
export async function sendTip(token: string, tip: TipRequest): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/display/tip`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Display-Token': token },
    body: JSON.stringify(tip),
  });
  if (response.status === 401) throw new DisplayAuthError(401);
  if (!response.ok) throw new Error(await failureMessage(response));
}

/** `data:` payload of one SSE frame, or null for a comment or keepalive. */
function frameData(frame: string): string | null {
  const line = frame.split('\n').find((l) => l.startsWith('data: '));
  return line ? line.slice(6) : null;
}

/**
 * Read the snapshot stream until it ends. Resolves when the server closes it (revoked, restarted) and
 * rejects with `DisplayAuthError` when the token is refused; the caller decides whether to reconnect.
 */
export async function readSnapshots(
  token: string,
  onSnapshot: (snapshot: DisplaySnapshot) => void,
  signal: AbortSignal
): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/display/stream`, {
    headers: { 'X-Display-Token': token },
    signal,
  });
  if (response.status === 401 || response.status === 403) throw new DisplayAuthError(response.status);
  if (!response.ok || !response.body) throw new Error(`Display stream failed (${response.status})`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
      const data = frameData(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (data) onSnapshot(JSON.parse(data) as DisplaySnapshot);
    }
  }
}

/** A message from another window is only trusted if it has the shape of a snapshot. */
export function isSnapshot(value: unknown): value is DisplaySnapshot {
  const candidate = value as Partial<DisplaySnapshot> | null;
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    Array.isArray(candidate.lines) &&
    typeof candidate.totalCents === 'number' &&
    typeof candidate.paymentStatus === 'string'
  );
}

export const formatCents = (cents: number): string => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toFixed(2)}`;
