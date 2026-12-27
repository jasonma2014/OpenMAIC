import { describe, expect, it } from 'vitest';

import {
  assertDatabaseUrlForEnvironment,
  assertSeparateDatabaseTargets,
  describeDatabaseTarget,
  isLocalDatabaseHost,
  parseDatabaseUrl,
} from '@/scripts/db-target.mjs';

const DEV_NEON =
  'postgresql://neondb_owner:secret@ep-red-hill-biwtu4po.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
const DEV_NEON_POOLED =
  'postgresql://neondb_owner:secret@ep-red-hill-biwtu4po-pooler.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
const PROD_NEON =
  'postgresql://neondb_owner:other@ep-dry-tooth-bis64gl1.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';

describe('database target guards', () => {
  it('parses Neon URLs and treats pooled/unpooled hosts as the same target', () => {
    const direct = parseDatabaseUrl(DEV_NEON);
    const pooled = parseDatabaseUrl(DEV_NEON_POOLED);
    expect(direct.host).toBe('ep-red-hill-biwtu4po.c-5.ap-southeast-1.aws.neon.tech');
    expect(direct.database).toBe('neondb');
    expect(pooled.targetKey).toBe(direct.targetKey);
    expect(direct.user).toBe('neondb_owner');
  });

  it('redacts credentials from log-safe descriptions', () => {
    const summary = describeDatabaseTarget(DEV_NEON);
    expect(summary).toBe('ep-red-hill-biwtu4po.c-5.ap-southeast-1.aws.neon.tech:5432/neondb');
    expect(summary).not.toContain('secret');
    expect(summary).not.toContain('neondb_owner');
  });

  it('rejects malformed or non-postgres URLs', () => {
    expect(() => parseDatabaseUrl('')).toThrow(/required/);
    expect(() => parseDatabaseUrl('mysql://user:pass@example.com/db')).toThrow(/scheme/);
    expect(() => parseDatabaseUrl('postgresql://user:pass@example.com')).toThrow(/database name/);
  });

  it('requires production to use an external database and not reuse dev', () => {
    expect(() =>
      assertDatabaseUrlForEnvironment('postgresql://user:pass@localhost:5432/openmaic', 'prod'),
    ).toThrow(/local\/private/);
    expect(() =>
      assertDatabaseUrlForEnvironment(
        'postgresql://user:pass@127.0.0.1:5432/openmaic',
        'production',
      ),
    ).toThrow(/local\/private/);
    expect(() =>
      assertDatabaseUrlForEnvironment(DEV_NEON_POOLED, 'prod', { devUrl: DEV_NEON }),
    ).toThrow(/matches the development database/);
    expect(() => assertDatabaseUrlForEnvironment(DEV_NEON, 'dev')).not.toThrow();
    expect(() =>
      assertDatabaseUrlForEnvironment(PROD_NEON, 'prod', { devUrl: DEV_NEON }),
    ).not.toThrow();
  });

  it('verifies dev and prod point at separate targets', () => {
    const pair = assertSeparateDatabaseTargets(DEV_NEON, PROD_NEON);
    expect(pair.dev.targetKey).not.toBe(pair.prod.targetKey);
    expect(() => assertSeparateDatabaseTargets(DEV_NEON, DEV_NEON_POOLED)).toThrow(/same target/);
  });

  it('recognizes local and private hostnames', () => {
    expect(isLocalDatabaseHost('localhost')).toBe(true);
    expect(isLocalDatabaseHost('[::1]')).toBe(true);
    expect(isLocalDatabaseHost('10.0.0.8')).toBe(true);
    expect(isLocalDatabaseHost('172.20.1.1')).toBe(true);
    expect(isLocalDatabaseHost('192.168.1.10')).toBe(true);
    expect(isLocalDatabaseHost('db.internal')).toBe(true);
    expect(isLocalDatabaseHost('ep-red-hill-biwtu4po.c-5.ap-southeast-1.aws.neon.tech')).toBe(
      false,
    );
  });
});
