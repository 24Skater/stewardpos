import { describe, it, expect } from 'vitest';
import { redactProviderSecrets, keepStoredProviderSecrets } from '../providerSecrets';

describe('redactProviderSecrets', () => {
  it('swaps secrets for a configured flag and leaves the rest', () => {
    const out = redactProviderSecrets({
      email: { provider: 'smtp', credentials: { host: 'mail.example.com', password: 'enc:v1:x', from: 'a@b.test' } },
      sms: { provider: 'twilio', credentials: { accountSid: 'AC1', authToken: 'enc:v1:y' } },
      smsQuietHours: { start: '21:00' },
    });
    expect(out).toEqual({
      email: { provider: 'smtp', credentials: { host: 'mail.example.com', from: 'a@b.test', passwordConfigured: true } },
      sms: { provider: 'twilio', credentials: { accountSid: 'AC1', authTokenConfigured: true } },
      smsQuietHours: { start: '21:00' },
    });
    expect(JSON.stringify(out)).not.toContain('enc:v1');
  });

  it('flags nothing for an empty secret', () => {
    expect(redactProviderSecrets({ email: { provider: 'sendgrid', credentials: { apiKey: '' } } })).toEqual({
      email: { provider: 'sendgrid', credentials: {} },
    });
  });
});

describe('keepStoredProviderSecrets', () => {
  const stored = { email: { provider: 'sendgrid', credentials: { apiKey: 'enc:v1:old', from: 'a@b.test' } } };

  it('keeps the stored secret when the field comes back blank or missing, and drops flags', () => {
    const out = keepStoredProviderSecrets(
      { email: { provider: 'sendgrid', credentials: { from: 'new@b.test', apiKeyConfigured: true } } },
      stored
    );
    expect(out).toEqual({ email: { provider: 'sendgrid', credentials: { from: 'new@b.test', apiKey: 'enc:v1:old' } } });
  });

  it('takes a newly typed secret', () => {
    const out = keepStoredProviderSecrets({ email: { provider: 'sendgrid', credentials: { apiKey: 'SG.new' } } }, stored) as {
      email: { credentials: { apiKey: string } };
    };
    expect(out.email.credentials.apiKey).toBe('SG.new');
  });

  it('does not carry a secret across to a different provider', () => {
    const out = keepStoredProviderSecrets({ email: { provider: 'mailgun', credentials: { domain: 'mg.test' } } }, stored) as {
      email: { credentials: Record<string, unknown> };
    };
    expect(out.email.credentials).toEqual({ domain: 'mg.test' });
  });
});
