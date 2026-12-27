/**
 * Database target parsing and environment guards.
 *
 * The application connects to an external PostgreSQL (Neon Free) through
 * `DATABASE_URL`. Development uses the Neon dev project; production uses the
 * separate Neon prod project. These helpers keep passwords out of logs and
 * reject configurations that would point production at localhost or reuse the
 * development database.
 */
import { pathToFileURL } from 'node:url';

/**
 * @typedef {object} DatabaseTarget
 * @property {string} url
 * @property {string} host
 * @property {string} port
 * @property {string} database
 * @property {string} user
 * @property {string} targetKey
 */

const LOCAL_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  'host.docker.internal',
]);

/**
 * @param {unknown} value
 * @param {string} [label]
 * @returns {string}
 */
function requireUrlString(value, label = 'DATABASE_URL') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} is required. Set it to the external PostgreSQL connection string.`);
  }
  return value.trim();
}

/**
 * @param {string} value
 * @param {string} [label]
 * @returns {DatabaseTarget}
 */
export function parseDatabaseUrl(value, label = 'DATABASE_URL') {
  const url = requireUrlString(value, label);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      `${label} is not a valid URL. Expected postgresql://<user>:<password>@<host>/<database>.`,
    );
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`${label} must use the postgres:// or postgresql:// scheme.`);
  }
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || '5432';
  let database;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  } catch {
    throw new Error(`${label} contains an invalid database name.`);
  }
  if (!database || database.includes('/')) {
    throw new Error(`${label} must include a database name in the URL path.`);
  }
  // Neon exposes pooled and unpooled hosts for the same branch. They are the
  // same database target for separation checks.
  const unpooledHost = host.replace(/-pooler(?=\.)/, '');
  const targetKey = `${unpooledHost}:${port}/${database}`;
  return { url, host, port, database, user: parsed.username, targetKey };
}

/**
 * Redacted form safe for logs and CI output.
 * @param {string} value
 * @param {string} [label]
 * @returns {string}
 */
export function describeDatabaseTarget(value, label = 'DATABASE_URL') {
  const target = parseDatabaseUrl(value, label);
  return `${target.host}:${target.port}/${target.database}`;
}

/**
 * @param {string} hostname
 * @returns {boolean}
 */
export function isLocalDatabaseHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (LOCAL_HOSTNAMES.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))
    return true;
  if (/^127\./.test(host)) return true;
  if (/^(10\.|192\.168\.|169\.254\.)/.test(host)) return true;
  const private172 = host.match(/^172\.(\d+)\./);
  if (private172) {
    const second = Number(private172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * @param {string} environment
 * @returns {'development' | 'production'}
 */
export function normalizeDatabaseEnvironment(environment) {
  const normalized = String(environment ?? '')
    .trim()
    .toLowerCase();
  if (normalized === 'dev' || normalized === 'development') return 'development';
  if (normalized === 'prod' || normalized === 'production') return 'production';
  throw new Error(`Unknown database environment "${environment}". Use dev or prod.`);
}

/**
 * @param {string} url
 * @param {'dev' | 'prod' | 'development' | 'production'} environment
 * @param {{ devUrl?: string }} [options]
 * @returns {{ target: DatabaseTarget; environment: 'development' | 'production' }}
 */
export function assertDatabaseUrlForEnvironment(url, environment, options = {}) {
  const normalized = normalizeDatabaseEnvironment(environment);
  const target = parseDatabaseUrl(url);
  if (normalized === 'production') {
    if (isLocalDatabaseHost(target.host)) {
      throw new Error(
        `Production database target ${target.host}:${target.port}/${target.database} is local/private. ` +
          'Production must use the external Neon prod database.',
      );
    }
    if (options.devUrl && String(options.devUrl).trim() !== '') {
      const devTarget = parseDatabaseUrl(options.devUrl, 'NEON_DEV_DATABASE_URL');
      if (devTarget.targetKey === target.targetKey) {
        throw new Error(
          'Production database target matches the development database. ' +
            'Use separate Neon dev and prod projects and keep DATABASE_URL separate per environment.',
        );
      }
    }
  }
  return { target, environment: normalized };
}

/**
 * @param {string} devUrl
 * @param {string} prodUrl
 * @returns {{ dev: DatabaseTarget; prod: DatabaseTarget }}
 */
export function assertSeparateDatabaseTargets(devUrl, prodUrl) {
  const dev = parseDatabaseUrl(devUrl, 'NEON_DEV_DATABASE_URL');
  const prod = parseDatabaseUrl(prodUrl, 'NEON_PROD_DATABASE_URL');
  if (dev.targetKey === prod.targetKey) {
    throw new Error(
      `Dev and prod database URLs point to the same target (${prod.host}:${prod.port}/${prod.database}). ` +
        'Use separate Neon projects.',
    );
  }
  return { dev, prod };
}

function runCli() {
  const args = process.argv.slice(2);
  const [command = 'check'] = args;
  const valueAfter = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };

  if (command === 'check') {
    const environment = valueAfter('--environment') ?? 'production';
    const url = process.env.DATABASE_URL;
    const devUrl = process.env.NEON_DEV_DATABASE_URL;
    const { target, environment: normalized } = assertDatabaseUrlForEnvironment(url, environment, {
      devUrl,
    });
    console.log(
      `Database target OK (${normalized}): ${target.host}:${target.port}/${target.database}`,
    );
    return;
  }

  if (command === 'check-pair') {
    const { dev, prod } = assertSeparateDatabaseTargets(
      process.env.NEON_DEV_DATABASE_URL,
      process.env.NEON_PROD_DATABASE_URL,
    );
    console.log(`Dev target:  ${dev.host}:${dev.port}/${dev.database}`);
    console.log(`Prod target: ${prod.host}:${prod.port}/${prod.database}`);
    console.log('Database targets are separate.');
    return;
  }

  throw new Error(`Unknown command "${command}". Use check or check-pair.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runCli();
  } catch (error) {
    console.error(`[db-target] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
