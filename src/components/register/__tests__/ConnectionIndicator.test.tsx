import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConnectionIndicator from '../ConnectionIndicator';
import { reportServerReachable } from '@/lib/offline/reachability';

function setOnline(value: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value);
}

afterEach(() => vi.restoreAllMocks());

describe('ConnectionIndicator', () => {
  it('shows Online as text in a status region', () => {
    setOnline(true);
    render(<ConnectionIndicator />);
    expect(screen.getByRole('status')).toHaveTextContent('Online');
  });

  it('shows Offline when the browser is offline', () => {
    setOnline(false);
    render(<ConnectionIndicator />);
    expect(screen.getByRole('status')).toHaveTextContent(/Offline/);
  });

  it('follows offline and online events', () => {
    setOnline(true);
    render(<ConnectionIndicator />);
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByRole('status')).toHaveTextContent(/Offline/);
    act(() => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByRole('status')).toHaveTextContent('Online');
  });

  it('shows Offline when the server stops answering although the browser reports a connection', () => {
    setOnline(true);
    render(<ConnectionIndicator />);
    act(() => reportServerReachable(false));
    expect(screen.getByRole('status')).toHaveTextContent(/Offline/);
    act(() => reportServerReachable(true));
    expect(screen.getByRole('status')).toHaveTextContent('Online');
  });
});
