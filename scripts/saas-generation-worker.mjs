#!/usr/bin/env node
/**
 * Independent executor for the school lesson generation queue.
 *
 * This process owns no generation code. It drains `/api/saas/generation/worker`
 * over HTTP so the actual work runs inside the Node server graph, while the
 * queue keeps moving without a browser request and without `after()`. Every
 * drain reclaims expired leases first, so a killed server or a dead executor is
 * replaced instead of leaving a lesson stuck at "running".
 *
 * Usage:
 *   OPENMAIC_WORKER_SECRET=... node scripts/saas-generation-worker.mjs
 *   OPENMAIC_WORKER_SECRET=... node scripts/saas-generation-worker.mjs --once
 *
 * Env:
 *   SAAS_WORKER_URL          default http://127.0.0.1:3002
 *   OPENMAIC_WORKER_SECRET   must match the server
 *   SAAS_WORKER_INTERVAL_MS  idle poll interval, default 5000
 *   SAAS_WORKER_LIMIT        jobs per drain, default 1
 */
const baseUrl = (process.env.SAAS_WORKER_URL ?? 'http://127.0.0.1:3002').replace(/\/$/, '');
const secret = process.env.OPENMAIC_WORKER_SECRET?.trim() ?? '';
const intervalMs = Number(process.env.SAAS_WORKER_INTERVAL_MS ?? '5000');
const limit = Number(process.env.SAAS_WORKER_LIMIT ?? '1');
const once = process.argv.includes('--once');

if (!secret) {
  console.error('OPENMAIC_WORKER_SECRET is required; the worker endpoint is inert without it.');
  process.exit(2);
}

async function drain() {
  const response = await fetch(`${baseUrl}/api/saas/generation/worker`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-openmaic-worker-secret': secret },
    body: JSON.stringify({ limit }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${response.status} ${body.error ?? 'drain failed'}`);
  return body;
}

async function main() {
  do {
    try {
      const result = await drain();
      const ran = Array.isArray(result.ran) ? result.ran.length : 0;
      if (result.reclaimed)
        console.log(`[generation-worker] reclaimed ${result.reclaimed} stale lease(s)`);
      if (ran) console.log(`[generation-worker] ran ${ran} job(s)`);
      if (once) return;
    } catch (error) {
      console.error(
        '[generation-worker] drain failed',
        error instanceof Error ? error.message : error,
      );
      if (once) process.exitCode = 1;
    }
    if (!once) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  } while (!once);
}

void main();
