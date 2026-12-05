import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * The system role bypasses row-level security, so only the named lookups in services/systemDb.ts (and
 * the setup guard's admin check, and the pool config itself) may connect as it. Anything else that
 * reaches for it is a way round tenant isolation.
 */
const SRC = join(__dirname, '..', '..');
// `systemPoolConfig` is the only way to a system-role connection (dbPools.ts builds it).
const ALLOWED = new Set(['services/dbPools.ts', 'services/setupState.ts', 'services/systemDb.ts']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

// The system credentials themselves: read from env by config, provisioned by the migrator and role
// check (which create the role, never connect as it), and turned into a pool config by dbPools.
const CREDENTIAL_READERS = new Set([
  'config/index.ts',
  'config/dbRoles.ts',
  'services/dbPools.ts',
  'services/dbRoles.ts',
  'services/migrator.ts',
]);

function filesMentioning(pattern: RegExp, allowed: Set<string>): string[] {
  return sourceFiles(SRC)
    .filter((path) => pattern.test(readFileSync(path, 'utf8')))
    .map((path) => relative(SRC, path).split(sep).join('/'))
    .filter((path) => !allowed.has(path));
}

describe('system pool boundary', () => {
  it('is used only by systemDb, setupState and dbPools', () => {
    expect(filesMentioning(/systemPoolConfig/, ALLOWED)).toEqual([]);
  });

  it('keeps the system credentials out of everything but config, provisioning and dbPools', () => {
    expect(filesMentioning(/systemUser|systemPassword|DB_SYSTEM/, CREDENTIAL_READERS)).toEqual([]);
  });
});
