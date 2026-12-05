import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DisplayAuthError,
  clearDisplayToken,
  formatCents,
  getDisplayToken,
  isSnapshot,
  pairDisplay,
  readSnapshots,
  sendTip,
  setDisplayToken,
} from '../customer-display-client';
import type { DisplaySnapshot } from '../api/display';

const snapshot: DisplaySnapshot = {
  lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0, tipPrompt: null, paymentStatus: 'idle', thankYou: false,
};

let fetchMock: ReturnType<typeof vi.fn>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function sse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  clearDisplayToken();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('display token storage', () => {
  it('stores, reads and clears the token', () => {
    expect(getDisplayToken()).toBeNull();
    setDisplayToken('sdt_x');
    expect(getDisplayToken()).toBe('sdt_x');
    clearDisplayToken();
    expect(getDisplayToken()).toBeNull();
  });

  it('keeps the token in memory when localStorage throws', () => {
    const boom = () => {
      throw new Error('denied');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(boom);

    setDisplayToken('sdt_mem');
    expect(getDisplayToken()).toBe('sdt_mem');
    clearDisplayToken();
    expect(getDisplayToken()).toBeNull();
  });
});

describe('pairDisplay', () => {
  it('returns the token and sends no credential', async () => {
    fetchMock.mockResolvedValueOnce(json(201, { success: true, data: { token: 'sdt_new' } }));

    expect(await pairDisplay('ABCD-2345')).toBe('sdt_new');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/display/pair');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('throws the server message on refusal', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { success: false, error: 'That pairing code has expired' }));

    await expect(pairDisplay('x')).rejects.toThrow('That pairing code has expired');
  });

  it('falls back to a plain message when the body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }));

    await expect(pairDisplay('x')).rejects.toThrow('Something went wrong');
  });
});

describe('sendTip', () => {
  it('posts the choice with the display token', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { success: true }));

    await sendTip('sdt_t', { presetBps: 1500 });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/display/tip');
    expect(init.headers).toMatchObject({ 'X-Display-Token': 'sdt_t' });
    expect(JSON.parse(String(init.body))).toEqual({ presetBps: 1500 });
  });

  it('reports a revoked token and a refused tip differently', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { success: false }));
    await expect(sendTip('t', { amountCents: 100 })).rejects.toBeInstanceOf(DisplayAuthError);

    fetchMock.mockResolvedValueOnce(json(400, { success: false, error: 'That tip is more than the sale' }));
    await expect(sendTip('t', { amountCents: 100 })).rejects.toThrow('That tip is more than the sale');
  });
});

describe('readSnapshots', () => {
  it('parses frames split across chunks and ignores keepalives', async () => {
    const frame = `event: snapshot\ndata: ${JSON.stringify({ ...snapshot, totalCents: 1100 })}\n\n`;
    fetchMock.mockResolvedValueOnce(sse([': keepalive\n\n', frame.slice(0, 20), frame.slice(20)]));
    const received: DisplaySnapshot[] = [];

    await readSnapshots('sdt_t', (s) => received.push(s), new AbortController().signal);

    expect(received).toHaveLength(1);
    expect(received[0].totalCents).toBe(1100);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers).toEqual({ 'X-Display-Token': 'sdt_t' });
  });

  it('rejects with DisplayAuthError when the token is refused', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }));
    await expect(readSnapshots('t', vi.fn(), new AbortController().signal)).rejects.toBeInstanceOf(DisplayAuthError);

    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(readSnapshots('t', vi.fn(), new AbortController().signal)).rejects.toBeInstanceOf(DisplayAuthError);
  });

  it('rejects on any other failure so the caller can reconnect', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 500 }));

    await expect(readSnapshots('t', vi.fn(), new AbortController().signal)).rejects.toThrow('Display stream failed (500)');
  });
});

describe('helpers', () => {
  it('trusts only things shaped like a snapshot', () => {
    expect(isSnapshot(snapshot)).toBe(true);
    expect(isSnapshot(null)).toBe(false);
    expect(isSnapshot('x')).toBe(false);
    expect(isSnapshot({ lines: 'no', totalCents: 1, paymentStatus: 'idle' })).toBe(false);
  });

  it('formats cents as dollars', () => {
    expect(formatCents(1100)).toBe('$11.00');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(-100)).toBe('-$1.00');
  });
});
