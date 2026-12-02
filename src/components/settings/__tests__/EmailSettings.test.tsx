import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Settings } from '@/lib/api';

const mailStatus = vi.fn();
vi.mock('@/lib/api', () => ({ adminApi: { email: { test: vi.fn() }, mail: { status: mailStatus } } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn(), dismiss: vi.fn(), toasts: [] }) }));

const { default: EmailSettings } = await import('../EmailSettings');
const withEmail = (email: unknown) => ({ providers: { email } }) as unknown as Settings;

beforeEach(() => {
  vi.clearAllMocks();
  mailStatus.mockResolvedValue({ hosted: false, addons: { email: false, sms: false } });
});

describe('EmailSettings', () => {
  it('shows no add-on note when standalone', async () => {
    render(<EmailSettings settings={{} as Settings} onChange={vi.fn()} />);
    await Promise.resolve();
    expect(screen.queryByTestId('email-addon-state')).not.toBeInTheDocument();
  });

  it('hosted and unset: says email is not set up, and the add-on can be added', async () => {
    mailStatus.mockResolvedValue({ hosted: true, addons: { email: false, sms: false } });
    render(<EmailSettings settings={{} as Settings} onChange={vi.fn()} />);
    const note = await screen.findByTestId('email-addon-state');
    expect(note).toHaveTextContent('Email is not set up for this organization');
    expect(note).toHaveTextContent('Add it in your account');
  });

  it('shows the fields for a SendGrid provider', () => {
    render(<EmailSettings settings={withEmail({ provider: 'sendgrid', credentials: {} })} onChange={vi.fn()} />);
    expect(screen.getByLabelText('API key')).toHaveAttribute('type', 'password');
  });
});

describe('EmailSettings hosted own provider', () => {
  it('marks From as required', async () => {
    mailStatus.mockResolvedValue({ hosted: true, addons: { email: false, sms: false } });
    render(<EmailSettings settings={withEmail({ provider: 'postmark', credentials: { apiKeyConfigured: true } })} onChange={vi.fn()} />);
    expect(await screen.findByLabelText('From address (required)')).toBeInTheDocument();
    expect((screen.getByLabelText('Server token') as HTMLInputElement).placeholder).toMatch(/Saved/);
  });
});
