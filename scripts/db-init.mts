/**
 * Create or update the application schemas in the configured external
 * PostgreSQL database (Neon dev or prod) and verify the required tables exist.
 *
 * The app also ensures schemas on first access, but deployments and Neon
 * project provisioning should run this explicitly:
 *
 *   pnpm db:init                              # uses DATABASE_URL or .env.local
 *   pnpm db:init --environment dev            # guard + dev target
 *   pnpm db:init --environment prod --env-file .env.production.local
 *
 * Production requires an external non-local target. Set DATABASE_URL in the
 * environment; the script never creates roles, databases, or drops data.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertDatabaseUrlForEnvironment,
  describeDatabaseTarget,
  normalizeDatabaseEnvironment,
  parseDatabaseUrl,
} from './db-target.mjs';

function parseArgs(argv: string[]) {
  let environment: 'development' | 'production' | undefined;
  let envFile: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--environment' || arg === '-e') {
      const value = argv[i + 1];
      if (!value) throw new Error('--environment requires dev or prod');
      environment = normalizeDatabaseEnvironment(value);
      i += 1;
    } else if (arg === '--env-file') {
      envFile = argv[i + 1];
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { environment, envFile };
}

function parseEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  if (!existsSync(path)) return values;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const [, key, raw] = match;
    let value = raw.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function loadEnvFile(path: string) {
  for (const [key, value] of Object.entries(parseEnvFile(path))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

const args = parseArgs(process.argv.slice(2));
if (!process.env.DATABASE_URL?.trim()) {
  const envFile = args.envFile ?? process.env.DB_ENV_FILE ?? '.env.local';
  loadEnvFile(resolve(process.cwd(), envFile));
}

let connectionString = process.env.DATABASE_URL?.trim();
if (!connectionString) {
  console.error(
    '[db:init] DATABASE_URL is required. Add it to the environment or .env.local (Neon dev), or pass --env-file.',
  );
  process.exit(1);
}

if (args.environment) {
  // In production mode also compare against the dev target: use the explicit
  // NEON_DEV_DATABASE_URL when present, otherwise read the local ignored
  // .env.local (development DATABASE_URL) when running on a developer machine.
  const devUrl =
    process.env.NEON_DEV_DATABASE_URL?.trim() ||
    parseEnvFile(resolve(process.cwd(), '.env.local')).DATABASE_URL;
  try {
    const guarded = assertDatabaseUrlForEnvironment(connectionString, args.environment, {
      devUrl,
    });
    connectionString = guarded.target.url;
    console.log(
      `[db:init] environment=${guarded.environment} target=${describeDatabaseTarget(connectionString)}`,
    );
  } catch (error) {
    console.error(`[db:init] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
} else {
  const target = parseDatabaseUrl(connectionString);
  console.log(`[db:init] target=${target.host}:${target.port}/${target.database}`);
}

// Env must be in place before the provider stack is imported.
process.env.DATABASE_URL = connectionString;

const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
const { openSaasDb } = await import('@/lib/saas/db');

const REQUIRED_TABLES = [
  // @openmaic/storage persistence/runtime/document/asset schemas
  'asset_blobs',
  'asset_entries',
  'document_stages',
  'runtime_sessions',
  'runtime_records',
  // app persistence additions
  'owner_material',
  'stage_meta',
  // SaaS / school / inline quiz schemas
  'saas_orgs',
  'saas_users',
  'saas_wallets',
  'saas_generation_jobs',
  'saas_audit_events',
  'saas_inline_questions',
] as const;

let pool: Awaited<ReturnType<typeof getServerPersistenceProvider>>['pool'] | undefined;
try {
  const provider = await getServerPersistenceProvider(connectionString);
  pool = provider.pool;
  await openSaasDb();
  const { rows } = await provider.pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const actual = new Set(rows.map((row) => row.tablename));
  const missing = REQUIRED_TABLES.filter((table) => !actual.has(table));
  if (missing.length > 0) {
    throw new Error(`Schema verification failed; missing tables: ${missing.join(', ')}`);
  }
  console.log(
    `[db:init] schema ready: ${REQUIRED_TABLES.length}/${REQUIRED_TABLES.length} required tables present (${actual.size} public tables total)`,
  );
} catch (error) {
  console.error(`[db:init] failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await pool?.end().catch(() => {});
}
