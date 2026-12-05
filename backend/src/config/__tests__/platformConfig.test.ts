import { describe, it, expect } from 'vitest';
import { assertPlatformConfig } from '../platform';

const TOKEN = `stw_svc_pos_${'a'.repeat(32)}`;
const CONSOLE = 'https://console.example.test';

describe('assertPlatformConfig', () => {
  it('accepts a standalone install (nothing set)', () => {
    expect(() => assertPlatformConfig({}, 'production')).not.toThrow();
  });

  it('accepts a complete hosted configuration', () => {
    expect(() => assertPlatformConfig({ rootDomain: 'example.test', consoleUrl: CONSOLE, serviceToken: TOKEN }, 'production')).not.toThrow();
  });

  it.each([
    ['no console url', { rootDomain: 'example.test', serviceToken: TOKEN }],
    ['no service token', { rootDomain: 'example.test', consoleUrl: CONSOLE }],
  ])('refuses a root domain with %s', (_name, platform) => {
    expect(() => assertPlatformConfig(platform, 'production')).toThrow(/PLATFORM_ROOT_DOMAIN needs/);
  });

  it('refuses a token that is another app\'s, or too short', () => {
    expect(() => assertPlatformConfig({ serviceToken: `stw_svc_table_${'a'.repeat(32)}` }, 'development')).toThrow(/PLATFORM_SERVICE_TOKEN/);
    expect(() => assertPlatformConfig({ serviceToken: 'stw_svc_pos_short' }, 'development')).toThrow(/PLATFORM_SERVICE_TOKEN/);
  });

  it('wants https for the console, except for localhost or outside production', () => {
    expect(() => assertPlatformConfig({ consoleUrl: 'http://console.example.test' }, 'production')).toThrow(/https/);
    expect(() => assertPlatformConfig({ consoleUrl: 'http://localhost:3100' }, 'production')).not.toThrow();
    expect(() => assertPlatformConfig({ consoleUrl: 'http://console.example.test' }, 'development')).not.toThrow();
    expect(() => assertPlatformConfig({ consoleUrl: 'not a url' }, 'development')).toThrow(/valid URL/);
  });
});
