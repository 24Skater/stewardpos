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

describe('system pool boundary', () => {
  it('is used only by systemDb, setupState and dbPools', () => {
    const users = sourceFiles(SRC)
      .filter((path) => readFileSync(path, 'utf8').includes('systemPoolConfig'))
      .map((path) => relative(SRC, path).split(sep).join('/'))
      .filter((path) => !ALLOWED.has(path));

    expect(users).toEqual([]);
  });
});
