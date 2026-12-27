/**
 * Cloudflare Worker + Container gateway for OpenMAIC.
 *
 * The Next.js standalone server runs inside one Cloudflare Container on port
 * 3000. PostgreSQL is external (Neon Free prod project); its connection string
 * is passed as DATABASE_URL through the OPENMAIC_CONTAINER_ENV_JSON Worker
 * secret. Requests are forwarded with the public Host and forwarded-proto
 * headers intact so Next.js Server Actions and absolute URLs keep working.
 */
import { DurableObject } from 'cloudflare:workers';

const APP_PORT = 3000;
const HEALTH_PATH = '/api/health';
const DEFAULT_INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_INACTIVITY_TIMEOUT_MS = 6 * 60 * 60 * 1000;
const READINESS_ATTEMPTS = 120;
const READINESS_DELAY_MS = 500;

/**
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
function parseContainerEnv(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('OPENMAIC_CONTAINER_ENV_JSON must be a JSON object of string values');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('OPENMAIC_CONTAINER_ENV_JSON must be a JSON object of string values');
  }
  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid environment variable name in OPENMAIC_CONTAINER_ENV_JSON: ${key}`);
    }
    if (typeof value !== 'string') {
      throw new Error(
        `Environment variable ${key} must be a string in OPENMAIC_CONTAINER_ENV_JSON`,
      );
    }
    env[key] = value;
  }
  return env;
}

/**
 * @param {string} value
 * @returns {Promise<string>}
 */
async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {string | undefined} raw
 * @returns {number}
 */
function resolveInactivityTimeout(raw) {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_INACTIVITY_TIMEOUT_MS;
  return Math.min(Math.floor(parsed), MAX_INACTIVITY_TIMEOUT_MS);
}

/**
 * @param {Request} request
 * @returns {Request}
 */
function forwardRequest(request) {
  const originalUrl = new URL(request.url);
  const publicHost = request.headers.get('host') || originalUrl.host;
  const forwardedProto = originalUrl.protocol === 'http:' ? 'http' : 'https';
  const url = new URL(request.url);
  url.protocol = 'http:';
  url.host = 'container';

  const forwarded = new Request(url, request);
  forwarded.headers.set('x-forwarded-host', publicHost);
  forwarded.headers.set('x-forwarded-proto', forwardedProto);
  forwarded.headers.delete('host');
  const clientIp = request.headers.get('cf-connecting-ip');
  if (clientIp && !forwarded.headers.has('x-forwarded-for')) {
    forwarded.headers.set('x-forwarded-for', clientIp);
  }
  return forwarded;
}

export class OpenMaicContainer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.starting = undefined;
    const container = ctx.container;
    if (container?.running) {
      const timeout = resolveInactivityTimeout(env.CONTAINER_INACTIVITY_TIMEOUT_MS);
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(timeout)).catch(() => {});
    }
  }

  async ensureStarted() {
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
  }

  async startAndWaitForPort() {
    const container = this.ctx.container;
    if (!container) throw new Error('No container is configured for this Durable Object');

    const rawEnv =
      typeof this.env.OPENMAIC_CONTAINER_ENV_JSON === 'string'
        ? this.env.OPENMAIC_CONTAINER_ENV_JSON
        : '';
    const envFingerprint = await sha256Hex(rawEnv);
    const storedFingerprint = await this.ctx.storage.get('envFingerprint');
    if (container.running && storedFingerprint && storedFingerprint !== envFingerprint) {
      await container.destroy('Container environment changed');
    }
    if (storedFingerprint !== envFingerprint) {
      await this.ctx.storage.put('envFingerprint', envFingerprint);
    }

    if (!container.running) {
      const appEnv = parseContainerEnv(rawEnv);
      container.start({
        env: {
          ...appEnv,
          NODE_ENV: 'production',
          PORT: String(APP_PORT),
          HOSTNAME: '0.0.0.0',
        },
        enableInternet: true,
      });
    }

    const timeout = resolveInactivityTimeout(this.env.CONTAINER_INACTIVITY_TIMEOUT_MS);
    await container.setInactivityTimeout(timeout);

    const port = container.getTcpPort(APP_PORT);
    let lastError;
    for (let attempt = 0; attempt < READINESS_ATTEMPTS; attempt += 1) {
      try {
        const response = await port.fetch(`http://container${HEALTH_PATH}`, {
          signal: AbortSignal.timeout(2000),
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error(`Health check returned ${response.status}`);
        return;
      } catch (error) {
        lastError = error;
        await scheduler.wait(READINESS_DELAY_MS);
      }
    }
    throw new Error(`Container did not become ready on port ${APP_PORT}`, { cause: lastError });
  }

  async fetch(request) {
    await this.ensureStarted();
    const container = this.ctx.container;
    if (!container) return new Response('Container is not configured', { status: 503 });
    return container.getTcpPort(APP_PORT).fetch(forwardRequest(request));
  }
}

const worker = {
  async fetch(request, env) {
    const stub = env.OPENMAIC_CONTAINER.getByName('openmaic');
    return stub.fetch(request);
  },
};

export default worker;
