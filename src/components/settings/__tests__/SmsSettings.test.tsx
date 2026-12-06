import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Settings } from '@/lib/api';

/** SMS card: provider fields, stored secrets stay hidden and kept, quiet hours, test send. */

const smsTest = vi.fn();
const toast = vi.fn();
const mailStatus = vi.fn();
vi.mock('@/lib/api', () => ({ adminApi: { sms: { test: smsTest }, mail: { status: mailStatus } } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }) }));

const { default: SmsSettings } = await import('../SmsSettings');

const withSms = (sms: unknown, extra: Record<string, unknown> = {}) =>
  ({ providers: { sms, ...extra } }) as unknown as Settings;

beforeEach(() => {
  vi.clearAllMocks();
  mailStatus.mockResolvedValue({ hosted: false, addons: { email: false, sms: false } });
});

describe('SmsSettings', () => {
  it('shows no credential fields while SMS is off', () => {
    render(<SmsSettings settings={{} as Settings} onChange={vi.fn()} />);
    expect(screen.queryByLabelText('Account SID')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Gateway URL')).not.toBeInTheDocument();
  });

  it('accepts a bare provider name', () => {
    render(<SmsSettings settings={withSms('http')} onChange={vi.fn()} />);
    expect(screen.getByLabelText('Gateway URL')).toBeInTheDocument();
    expect(screen.getByLabelText('Bearer token')).toHaveAttribute('type', 'password');
  });

  it('writes a typed credential into the provider entry', () => {
    const onChange = vi.fn();
    render(<SmsSettings settings={withSms({ provider: 'twilio', credentials: {} })} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Account SID'), { target: { value: 'AC1' } });

    expect(onChange).toHaveBeenCalledWith({
      providers: { sms: { provider: 'twilio', credentials: { accountSid: 'AC1' } } },
    });
  });

  it('shows a saved secret as saved, never its value', () => {
    const onChange = vi.fn();
    render(
      <SmsSettings settings={withSms({ provider: 'twilio', credentials: { authTokenConfigured: true } })} onChange={onChange} />
    );

    const field = screen.getByLabelText('Auth token') as HTMLInputElement;
    expect(field.value).toBe('');
    expect(field.placeholder).toMatch(/Saved/);

    fireEvent.change(field, { target: { value: 'new-token' } });
    expect(onChange).toHaveBeenLastCalledWith({
      providers: { sms: { provider: 'twilio', credentials: { authTokenConfigured: true, authToken: 'new-token' } } },
    });
  });

  it('saves quiet hours next to the provider entry', () => {
    const onChange = vi.fn();
    render(<SmsSettings settings={withSms('off', { smsQuietHours: { start: '21:00' } })} onChange={onChange} />);

    expect((screen.getByLabelText('Quiet hours start') as HTMLInputElement).value).toBe('21:00');
    fireEvent.change(screen.getByLabelText('Quiet hours end'), { target: { value: '08:00' } });

    expect(onChange).toHaveBeenCalledWith({
      providers: { sms: 'off', smsQuietHours: { start: '21:00', end: '08:00' } },
    });
  });

  it('keeps the test button off until a number is typed, then reports the result', async () => {
    smsTest.mockResolvedValue({ status: 'sent' });
    render(<SmsSettings settings={withSms('twilio')} onChange={vi.fn()} />);

    const button = screen.getByRole('button', { name: 'Test send' });
    expect(button).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Send a test to (must not have opted out)'), { target: { value: '5551234567' } });
    fireEvent.click(button);

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Test text sent' })));
    expect(smsTest).toHaveBeenCalledWith('5551234567');
  });

  it('reports a refused or failed test as an error', async () => {
    smsTest.mockResolvedValueOnce({ status: 'failed', detail: 'No consent' }).mockRejectedValueOnce(new Error('offline'));
    render(<SmsSettings settings={withSms('twilio')} onChange={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Send a test to (must not have opted out)'), { target: { value: '5551234567' } });

    fireEvent.click(screen.getByRole('button', { name: 'Test send' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ title: 'Test text failed', description: 'No consent', variant: 'destructive' })
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Test send' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Test text failed', variant: 'destructive' }))
    );
  });
});

describe('SmsSettings when hosted', () => {
  it('says SMS is not set up and shows the add-on state', async () => {
    mailStatus.mockResolvedValue({ hosted: true, addons: { email: false, sms: true } });
    render(<SmsSettings settings={{} as Settings} onChange={vi.fn()} />);
    const note = await screen.findByTestId('sms-addon-state');
    expect(note).toHaveTextContent('Included in your plan');
    expect(note).toHaveTextContent('SMS is not set up for this organization');
  });

  it('prompts to add the add-on when the console does not report it', async () => {
    mailStatus.mockResolvedValue({ hosted: true, addons: { email: false, sms: false } });
    render(<SmsSettings settings={withSms({ provider: 'platform' })} onChange={vi.fn()} />);
    expect(await screen.findByTestId('sms-addon-state')).toHaveTextContent('Add it in your account');
  });
});

describe('SmsSettings hosted gateway', () => {
  it('shows a saved http provider as unset, with a note', async () => {
    mailStatus.mockResolvedValue({ hosted: true, addons: { email: false, sms: false } });
    render(<SmsSettings settings={withSms({ provider: 'http', credentials: {} })} onChange={vi.fn()} />);
    const note = await screen.findByTestId('sms-addon-state');
    expect(note).toHaveTextContent('HTTP gateway you saved earlier is not available');
    expect(screen.queryByLabelText('Gateway URL')).not.toBeInTheDocument();
  });
});
