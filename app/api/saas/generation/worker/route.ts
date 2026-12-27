import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { isSaasEnabled } from '@/lib/config/feature-flags';
import { apiError, apiSuccess } from '@/lib/server/api-response';
import { openSaasDb } from '@/lib/saas/db';
import {
  nextQueuedSchoolGenerationJob,
  reclaimExpiredSchoolGenerationJobs,
} from '@/lib/saas/generation-jobs';
import { generateSchoolLesson } from '@/lib/saas/generation-runner';

export const runtime = 'nodejs';
export const maxDuration = 800;

const retrySchema = z.object({
  stageId: z.uuid(),
  failedAttempts: z.number().int().min(1).max(2_147_483_646),
});

function authorized(request: NextRequest): boolean {
  const expected = process.env.OPENMAIC_WORKER_SECRET?.trim() ?? '';
  if (!expected) return false;
  const given = request.headers.get('x-openmaic-worker-secret') ?? '';
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Drain the durable generation queue from an executor that is not a browser
 * request.
 *
 * The route exists so a separate worker process can drive jobs without
 * importing the Next server graph (the workspace packages are ESM-only and the
 * app is not). It is inert unless OPENMAIC_WORKER_SECRET is configured, and
 * every job it starts still competes for the same lease, so an accidental
 * second worker cannot duplicate work.
 */
export async function POST(request: NextRequest) {
  if (!isSaasEnabled() || !authorized(request))
    return apiError('INVALID_REQUEST', 404, 'Not found');
  const body = ((await request.json().catch(() => null)) ?? {}) as {
    limit?: number;
    retry?: unknown;
  };
  const limit = Math.min(Math.max(Number(body.limit) || 1, 1), 10);
  try {
    const db = await openSaasDb();
    if (body.retry !== undefined) {
      const parsed = retrySchema.safeParse(body.retry);
      if (!parsed.success) return apiError('INVALID_REQUEST', 400, '无效的重试请求');
      const { stageId, failedAttempts } = parsed.data;
      const result = await db.query<{ org_id: string }>(
        "SELECT org_id FROM saas_generation_jobs WHERE stage_id = $1 AND status = 'failed' AND attempts = $2",
        [stageId, failedAttempts],
      );
      const job = result.rows[0];
      const claimed = job
        ? await generateSchoolLesson(stageId, job.org_id, request.nextUrl.origin, failedAttempts)
        : false;
      return apiSuccess({ reclaimed: 0, ran: [{ stageId, claimed }] });
    }
    const reclaimed = await reclaimExpiredSchoolGenerationJobs(db);
    const ran: Array<{ stageId: string; claimed: boolean }> = [];
    for (let index = 0; index < limit; index += 1) {
      const job = await nextQueuedSchoolGenerationJob(db);
      if (!job) break;
      const claimed = await generateSchoolLesson(job.stageId, job.orgId, request.nextUrl.origin);
      // A job that lost its lease to another executor is not reported as run,
      // and the drain stops instead of racing the same queue head.
      if (!claimed) break;
      ran.push({ stageId: job.stageId, claimed });
    }
    return apiSuccess({ reclaimed, ran });
  } catch (error) {
    console.error('Generation worker drain failed', error);
    return apiError('INTERNAL_ERROR', 503, '后台执行进程暂时不可用');
  }
}
