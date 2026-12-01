import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { DisplaySnapshot } from '@/lib/api/display';

const client = vi.hoisted(() => ({
  readSnapshots: vi.fn(),
  pairDisplay: vi.fn(),
  sendTip: vi.fn(),
  getDisplayToken: vi.fn(),
  setDisplayToken: vi.fn(),
  clearDisplayToken: vi.fn(),
}));

vi.mock('@/lib/customer-display-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/customer-display-client')>()),
  ...client,
}));

import { useCustomerDisplay } from '../useCustomerDisplay';
import { DisplayAuthError, DISPLAY_CHANNEL, THANK_YOU_MS } from '@/lib/customer-display-client';

const idle: DisplaySnapshot = {
  lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0, tipPrompt: null, paymentStatus: 'idle', thankYou: false,
};

/** Delivers a posted message to every other open channel of the same name, like a second tab. */
class FakeChannel {
  static open: FakeChannel[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  constructor(public name: string) {
    FakeChannel.open.push(this);
  }
  postMessage(data: unknown) {
    for (const other of FakeChannel.open) if (other !== this && other.name === this.name) other.onmessage?.({ data } as MessageEvent<unknown>);
  }
  close() {
    FakeChannel.open = FakeChannel.open.filter((c) => c !== this);
  }
}

beforeEach(() => {
  client.readSnapshots.mockReset();
  client.pairDisplay.mockReset();
  client.sendTip.mockReset();
  client.getDisplayToken.mockReset();
  client.setDisplayToken.mockReset();
  client.clearDisplayToken.mockReset();
  FakeChannel.open = [];
  vi.stubGlobal('BroadcastChannel', FakeChannel);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('paired display', () => {
  it('follows the stream and reports it live', async () => {
    client.getDisplayToken.mockReturnValue('sdt_t');
    client.readSnapshots.mockImplementation(async (_token: string, onSnapshot: (s: DisplaySnapshot) => void) => {
      onSnapshot({ ...idle, totalCents: 1100, paymentStatus: 'cart' });
      await new Promise(() => undefined);
    });

    const { result } = renderHook(() => useCustomerDisplay());

    await waitFor(() => expect(result.current.connection).toBe('live'));
    expect(result.current.snapshot?.totalCents).toBe(1100);
  });

  it('forgets a refused token and falls back to the pairing form', async () => {
    client.getDisplayToken.mockReturnValue('sdt_revoked');
    client.readSnapshots.mockRejectedValue(new DisplayAuthError(401));

    const { result } = renderHook(() => useCustomerDisplay());

    await waitFor(() => expect(result.current.connection).toBe('unpaired'));
    expect(client.clearDisplayToken).toHaveBeenCalled();
    expect(result.current.snapshot).toBeNull();
  });

  it('reconnects after the stream drops', async () => {
    vi.useFakeTimers();
    client.getDisplayToken.mockReturnValue('sdt_t');
    client.readSnapshots.mockRejectedValueOnce(new Error('network')).mockImplementation(async () => new Promise(() => undefined));

    const { result } = renderHook(() => useCustomerDisplay());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.connection).toBe('offline');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(client.readSnapshots).toHaveBeenCalledTimes(2);
    expect(result.current.connection).toBe('connecting');
  });

  it('sends the tip with its token and returns to idle once the thank-you has been shown', async () => {
    vi.useFakeTimers();
    client.getDisplayToken.mockReturnValue('sdt_t');
    client.sendTip.mockResolvedValue(undefined);
    client.readSnapshots.mockImplementation(async (_token: string, onSnapshot: (s: DisplaySnapshot) => void) => {
      onSnapshot({ ...idle, paymentStatus: 'paid', thankYou: true });
      await new Promise(() => undefined);
    });

    const { result } = renderHook(() => useCustomerDisplay());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.snapshot?.thankYou).toBe(true);

    await act(async () => {
      await result.current.choose({ presetBps: 1500 });
    });
    expect(client.sendTip).toHaveBeenCalledWith('sdt_t', { presetBps: 1500 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(THANK_YOU_MS + 10);
    });
    expect(result.current.snapshot).toMatchObject({ thankYou: false, paymentStatus: 'idle' });
  });
});

describe('unpaired display', () => {
  it('starts unpaired and refuses a tip', async () => {
    client.getDisplayToken.mockReturnValue(null);

    const { result } = renderHook(() => useCustomerDisplay());

    expect(result.current.connection).toBe('unpaired');
    await expect(result.current.choose({ presetBps: 1500 })).rejects.toThrow('This screen is not paired');
  });

  it('pairs, stores the token and starts streaming', async () => {
    client.getDisplayToken.mockReturnValue(null);
    client.pairDisplay.mockResolvedValue('sdt_new');
    client.readSnapshots.mockImplementation(async () => new Promise(() => undefined));
    const { result } = renderHook(() => useCustomerDisplay());

    await act(async () => {
      await result.current.pair('ABCD-2345');
    });

    expect(client.setDisplayToken).toHaveBeenCalledWith('sdt_new');
    await waitFor(() => expect(client.readSnapshots).toHaveBeenCalledWith('sdt_new', expect.any(Function), expect.any(AbortSignal)));
  });

  it('mirrors the register in the same browser over the broadcast channel, and ignores junk', async () => {
    client.getDisplayToken.mockReturnValue(null);
    const { result } = renderHook(() => useCustomerDisplay());
    const register = new FakeChannel(DISPLAY_CHANNEL);

    act(() => register.postMessage({ nonsense: true }));
    expect(result.current.snapshot).toBeNull();

    act(() => register.postMessage({ ...idle, totalCents: 500, paymentStatus: 'cart' }));
    expect(result.current.snapshot?.totalCents).toBe(500);
    expect(result.current.connection).toBe('mirror');
  });

  it('copes with a browser that has no BroadcastChannel', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    client.getDisplayToken.mockReturnValue(null);

    const { result } = renderHook(() => useCustomerDisplay());

    expect(result.current.connection).toBe('unpaired');
  });
});
