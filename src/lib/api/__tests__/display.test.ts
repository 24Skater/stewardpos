import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DisplayAuthError, displayApi, pairDisplay, sendDisplayTip, streamDisplay, type DisplayView } from '../display';

/** The paths, verbs and headers `backend/src/api/routes/display.ts` serves. */
const VIEW: DisplayView = {
  lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0,
  tipPrompt: null, paymentStatus: 'idle', thankYou: false, brand: { storeName: 'Shop', logoUrl: null },
};

let fetchMock: ReturnType<typeof vi.fn>;
const ok = (data: unknown = {}) =>
  new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  fetchMock = vi.fn(async () => ok());
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('displayApi', () => {
  it('uses the session routes for the register and the admin screen', async () => {
    await displayApi.pushCart({ items: [], paymentStatus: 'idle' });
    await displayApi.chosenTip();
    await displayApi.list('r1');
    await displayApi.create({ registerId: 'r1', isTouch: true });
    await displayApi.setTouch('d1', false);
    await displayApi.revoke('d1');
    expect(fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      'PUT /api/display/cart',
      'GET /api/display/tip',
      'GET /api/display/devices?registerId=r1',
      'POST /api/display/devices',
      'PATCH /api/display/devices/d1',
      'DELETE /api/display/devices/d1',
    ]);
  });
});

describe('the display screen client', () => {
  it('pairs without credentials and sends the token only in X-Display-Token', async () => {
    fetchMock.mockResolvedValueOnce(ok({ token: 'sdt_x', isTouch: true }));
    expect(await pairDisplay('ABCD-2345')).toEqual({ token: 'sdt_x', isTouch: true });
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json' });

    await sendDisplayTip('sdt_x', { presetBps: 1500 });
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/display/tip');
    expect(init.headers).toMatchObject({ 'X-Display-Token': 'sdt_x' });
    expect(init.headers.Authorization).toBeUndefined();
  });

  it('turns a 401 into DisplayAuthError and any other failure into an error with the server message', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'revoked' }), { status: 401 }));
    await expect(sendDisplayTip('t', { presetBps: 1 })).rejects.toBeInstanceOf(DisplayAuthError);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'That tip is more than the sale' }), { status: 400 }));
    await expect(sendDisplayTip('t', { amountCents: 9 })).rejects.toThrow('That tip is more than the sale');
  });

  it('reads stream frames, including one split across chunks', async () => {
    const encoder = new TextEncoder();
    const frame = `data: ${JSON.stringify({ ...VIEW, totalCents: 500 })}\n\n`;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(VIEW)}\n\n: ping\n\n`));
        controller.enqueue(encoder.encode(frame.slice(0, 20)));
        controller.enqueue(encoder.encode(frame.slice(20)));
        controller.close();
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(stream, { status: 200 }));
    const views: DisplayView[] = [];
    await streamDisplay('sdt_x', (v) => views.push(v), new AbortController().signal);
    expect(views.map((v) => v.totalCents)).toEqual([0, 500]);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'X-Display-Token': 'sdt_x' });
  });

  it('rejects a revoked token on the stream', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    await expect(streamDisplay('t', () => undefined, new AbortController().signal)).rejects.toBeInstanceOf(DisplayAuthError);
  });
});
